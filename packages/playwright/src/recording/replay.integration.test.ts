import { stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { blend, createHuman } from '../index';
import type { Timeline, TimelineEvent } from './index';
import { type ReplayStepUpdate, recordReplay, replayTimeline, timelineSecrets } from './replay';

/**
 * Real-browser integration tests for `replayTimeline`. Run in `instant` speed
 * with the cursor off so they're fast and headless. They cover what a replay
 * reports: pass, fail, skipped, abort, and the settings it ran with. That every
 * event type maps to the right call is `round-trip.integration.test.ts`.
 */

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const PAGE = `<!doctype html><body>
  <button id="btn" onclick="document.getElementById('out').textContent = 'clicked'">Go</button>
  <input id="name" />
  <span id="out">idle</span>
</body>`;

const event = (
  type: string,
  params: Record<string, unknown>,
  inputValue?: string,
): TimelineEvent => ({
  type,
  params,
  tMs: 0,
  durationMs: 0,
  ...(inputValue === undefined ? {} : { inputValue }),
});

describe('replayTimeline (integration)', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    await browser?.close();
  });

  const freshPage = async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(2500); // keep failing-selector waits short
    await page.setContent(PAGE);
    return page;
  };

  it('replays a clean timeline and reports pass per step', async () => {
    const page = await freshPage();
    const updates: string[] = [];
    const result = await replayTimeline(
      page,
      [
        event('click', { target: '#btn' }),
        event('type', { target: '#name' }, 'Ada'),
        event('assert', { kind: 'visible', target: '#name' }),
        event('assert', { kind: 'text', target: '#out', value: 'clicked' }),
      ],
      { speed: 'instant', cursor: false, onStep: (u) => updates.push(`${u.index}:${u.status}`) },
    );

    expect(result.status).toBe('pass');
    expect(result.steps.map((s) => s.status)).toEqual(['pass', 'pass', 'pass', 'pass']);
    expect(updates).toContain('0:running');
    expect(updates).toContain('3:pass');
    expect(await page.locator('#name').inputValue()).toBe('Ada');
  });

  it('stops at the first failing step and leaves the rest unrun', async () => {
    const page = await freshPage();
    const result = await replayTimeline(
      page,
      [
        event('click', { target: '#btn' }),
        event('click', { target: '#missing' }),
        event('type', { target: '#name' }, 'x'),
      ],
      { speed: 'instant', cursor: false },
    );

    expect(result.status).toBe('fail');
    expect(result.failedIndex).toBe(1);
    expect(result.steps).toHaveLength(2); // the third step never ran
    expect(result.steps.at(1)?.status).toBe('fail');
    expect(await page.locator('#name').inputValue()).toBe('');
  });

  it('fails on an assertion mismatch with a descriptive error', async () => {
    const page = await freshPage();
    const result = await replayTimeline(
      page,
      [event('assert', { kind: 'text', target: '#out', value: 'clicked' })],
      {
        speed: 'instant',
        cursor: false,
      },
    );

    expect(result.status).toBe('fail');
    expect(result.failedIndex).toBe(0);
    expect(result.steps.at(0)?.error).toContain('expected text');
  });

  it.each([
    ['a pause', event('sleep', { ms: 500 })],
    ['reading', event('read', { target: '#out', withMotion: false })],
  ])('fails when the page is closed during %s, which does not need it', async (_, step) => {
    const page = await freshPage();
    await page.locator('#out').evaluate((out) => {
      out.textContent = 'A text that takes a person more than a moment to read to its end.';
    });
    const result = await replayTimeline(page, [event('hover', { target: '#btn' }), step], {
      speed: 'human',
      cursor: false,
      onStep: ({ index, status }) => {
        if (index === 1 && status === 'running') setTimeout(() => page.close(), 100);
      },
    });

    expect(result.status).toBe('fail');
    expect(result.failedIndex).toBe(1);
    expect(result.steps[1]?.error).toBe('The page was closed before this step was over.');
  });

  it('fails a check of the address when the page is closed', async () => {
    const page = await freshPage();
    const check = event('assert', { kind: 'url', value: page.url() });
    const replay = () => replayTimeline(page, [check], { speed: 'instant', cursor: false });

    expect((await replay()).status).toBe('pass');
    await page.close();
    expect((await replay()).steps[0]?.error).toBe('The page was closed before this step was over.');
  });

  it('rejects with an AbortError when the signal is already aborted', async () => {
    const page = await freshPage();
    const controller = new AbortController();
    controller.abort();
    await expect(
      replayTimeline(page, [event('click', { target: '#btn' })], {
        signal: controller.signal,
        cursor: false,
      }),
    ).rejects.toThrow('Replay aborted');
  });

  describe('steps nobody can perform', () => {
    const UNPERFORMABLE: readonly [string, TimelineEvent, RegExp][] = [
      [
        'an action type from a newer version',
        event('teleport', {}),
        /unknown action type "teleport"/,
      ],
      ['a type that is an object property', event('constructor', {}), /unknown action type/],
      ['a masked password', event('type', { target: '#name', length: 8 }), /not recorded/],
      ['a masked paste', event('paste', { target: '#name' }), /not recorded/],
      ['a read of a word count', event('read', { target: '12 words' }), /12 words/],
      ['a read of literal text', event('read', { target: 'text:40 chars' }), /40 chars/],
      [
        'a step that failed while recording',
        { ...event('click', { target: '#missing' }), error: 'Timeout 500ms exceeded' },
        /failed when it was recorded: Timeout 500ms exceeded/,
      ],
    ];

    for (const [name, step, reason] of UNPERFORMABLE) {
      it(`are reported as skipped, not passed: ${name}`, async () => {
        const page = await freshPage();
        const updates: ReplayStepUpdate[] = [];
        const result = await replayTimeline(page, [step, event('click', { target: '#btn' })], {
          speed: 'instant',
          cursor: false,
          onStep: (update) => updates.push(update),
        });
        expect(result.skipped).toBe(1);
        expect(result.steps[0]).toMatchObject({
          status: 'skipped',
          reason: expect.stringMatching(reason),
        });
        // One update, and never `running`: nothing was started.
        expect(updates.map((u) => `${u.index}:${u.status}`)).toEqual([
          '0:skipped',
          '1:running',
          '1:pass',
        ]);
        expect(result.status).toBe('pass');
      });
    }

    it('are not confused with typing nothing on purpose', async () => {
      const page = await freshPage();
      const result = await replayTimeline(page, [event('type', { target: '#name', length: 0 })], {
        cursor: false,
      });
      expect(result).toMatchObject({ skipped: 0, steps: [{ status: 'pass' }] });
    });
  });

  it('fails a step that names no selector, saying what to do about it', async () => {
    const page = await freshPage();
    const target = "getByRole('button')";
    const result = await replayTimeline(
      page,
      [event('click', { target, unresolved: ['target'] })],
      { speed: 'instant', cursor: false },
    );
    expect(result.status).toBe('fail');
    expect(result.steps[0]?.error).toContain(`no selector was recorded for its target (${target})`);
  });

  it('fails a step with broken params instead of acting on a guess', async () => {
    const page = await freshPage();
    const result = await replayTimeline(page, [event('assert', { kind: 'gone', target: '#btn' })], {
      cursor: false,
    });
    expect(result.steps[0]?.error).toBe('params.kind must be one of visible, text, url');
  });

  describe('secrets', () => {
    const secret = event('type', { target: '#name', secret: 'HUMANJS-TEST_SECRET' }, 'captured');
    const secrets = ['HUMANJS_TEST_SECRET'];
    const instant = { speed: 'instant', cursor: false } as const;

    it('are read from the environment, under the name exported code uses', async () => {
      const page = await freshPage();
      vi.stubEnv('HUMANJS_TEST_SECRET', 'from the environment');
      try {
        const result = await replayTimeline(page, [secret], { ...instant, secrets });
        expect(result.status).toBe('pass');
        expect(await page.locator('#name').inputValue()).toBe('from the environment');
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('fail the step by name when unset, and type nothing', async () => {
      const page = await freshPage();
      const result = await replayTimeline(page, [secret], { ...instant, secrets });
      expect(result.status).toBe('fail');
      expect(result.steps[0]?.error).toContain('HUMANJS_TEST_SECRET');
      expect(await page.locator('#name').inputValue()).toBe('');
    });

    it('have to be allowed by name, before anything is done', async () => {
      const other = event('paste', { target: '#name', secret: 'HUMANJS_TEST_OTHER' });
      const steps = [event('click', { target: '#btn' }), secret, other, secret];
      const page = await freshPage();
      vi.stubEnv('HUMANJS_TEST_SECRET', 'from the environment');
      vi.stubEnv('HUMANJS_TEST_OTHER', 'from the environment too');
      try {
        await expect(replayTimeline(page, steps, instant)).rejects.toThrow(
          /: HUMANJS_TEST_SECRET, HUMANJS_TEST_OTHER\. .*"secrets"/,
        );
        const one = replayTimeline(page, steps, { ...instant, secrets });
        await expect(one).rejects.toThrow(/: HUMANJS_TEST_OTHER\. /);
        await expect(recordReplay(page, steps, instant)).rejects.toThrow('HUMANJS_TEST_SECRET');
        expect(await page.locator('#out').textContent()).toBe('idle');

        const result = await replayTimeline(page, steps, {
          ...instant,
          secrets: timelineSecrets(steps),
        });
        expect(result.status).toBe('pass');
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('are listed for whoever decides, once each and only where they are read', () => {
      const failed = {
        ...secret,
        params: { ...secret.params, secret: 'UNUSED' },
        error: 'Timeout',
      };
      const click = event('click', { target: '#btn', secret: 'NOT_TYPED' });
      expect(timelineSecrets([secret, failed, click, secret])).toEqual(['HUMANJS_TEST_SECRET']);
    });
  });

  it('replays the events it was given, whatever happens to the list meanwhile', async () => {
    const page = await freshPage();
    const live = [event('click', { target: '#btn' }), event('type', { target: '#name' }, 'Ada')];
    const result = await replayTimeline(page, live, {
      speed: 'instant',
      cursor: false,
      onStep: ({ status }) => {
        if (status === 'running') live.unshift(event('click', { target: '#missing' }));
      },
    });
    expect(result.steps.map((step) => step.type)).toEqual(['click', 'type']);
    expect(result.status).toBe('pass');
  });

  describe('settings', () => {
    const profile = blend('distracted', 'fast', 0.4);
    const recorded: Timeline = {
      version: 1,
      name: 'checkout',
      personality: profile.name,
      personalityProfile: profile,
      seed: 7,
      speed: 'instant',
      durationMs: 0,
      events: [event('click', { target: '#btn' })],
    };

    /** The settings `recordReplay` stamps on its clip, which are the ones it ran with. */
    const stamp = async (
      ...args: Parameters<typeof recordReplay> extends [unknown, ...infer R] ? R : never
    ) => {
      const clip = await recordReplay(await freshPage(), ...args);
      await clip.dispose();
      const { personality, personalityProfile, seed, speed, name } = clip.timeline;
      return { personality, personalityProfile, seed, speed, name };
    };

    it('come from the timeline', async () => {
      expect(await stamp(recorded, { cursor: false })).toEqual({
        personality: profile.name,
        personalityProfile: profile,
        seed: 7,
        speed: 'instant',
        name: 'checkout',
      });
    });

    it('yield to an explicit option, one at a time', async () => {
      const used = await stamp(recorded, { cursor: false, personality: 'precise', seed: 'mine' });
      expect(used).toMatchObject({ personality: 'precise', seed: 'mine', speed: 'instant' });
      expect(used.personalityProfile).toBeUndefined();
    });

    it('fall back to the defaults, also for a name nothing resolves', async () => {
      const { personalityProfile: _, ...nameOnly } = recorded;
      const defaults = { personality: 'careful', seed: null, speed: 'human' };
      expect(await stamp(recorded.events, { cursor: false })).toMatchObject(defaults);
      expect(
        await stamp({ ...nameOnly, seed: null, speed: 'warp' }, { cursor: false }),
      ).toMatchObject(defaults);
    });
  });

  it('a step that failed and was caught while recording is not part of the flow', async () => {
    const page = await freshPage();
    page.setDefaultTimeout(300);
    const human = await createHuman(page, { speed: 'instant', cursor: false });
    const recording = await human.record({ video: false }, async () => {
      await human.click('#cookie-banner').catch(() => undefined);
      await human.click('#btn');
    });
    const again = await freshPage();
    const result = await replayTimeline(again, recording.timeline, { cursor: false });
    expect(result).toMatchObject({ status: 'pass', skipped: 1 });
    expect(await again.locator('#out').textContent()).toBe('clicked');
  });

  it('a recording says how big the page was, unless it is as big as its window', async () => {
    const sizeOf = async (viewport: { width: number; height: number } | null) => {
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      await page.setContent(PAGE);
      const human = await createHuman(page, { speed: 'instant', cursor: false });
      const recording = await human.record({ video: false }, () => human.click('#btn'));
      const clip = await recordReplay(page, recording.timeline, { cursor: false });
      await clip.dispose();
      await context.close();
      return [recording.timeline.viewport, clip.timeline.viewport];
    };
    const phone = { width: 390, height: 844 };
    expect(await sizeOf(phone)).toEqual([phone, phone]);
    expect(await sizeOf(null)).toEqual([undefined, undefined]);
  });

  it('recordReplay captures frames and exports a non-empty gif', async () => {
    const page = await freshPage();
    // Default 'human' speed so the replay spans enough wall-clock to capture
    // several frames; low fps keeps the test fast.
    const rec = await recordReplay(
      page,
      [event('click', { target: '#btn' }), event('type', { target: '#name' }, 'Ada')],
      { fps: 8 },
    );
    expect(rec.hasVideo).toBe(true);

    const out = join(tmpdir(), `humanjs-replay-test-${process.pid}.gif`);
    try {
      await rec.toGif(out);
      expect((await stat(out)).size).toBeGreaterThan(0);
    } finally {
      await rec.dispose();
      await unlink(out).catch(() => {});
    }
  });
});
