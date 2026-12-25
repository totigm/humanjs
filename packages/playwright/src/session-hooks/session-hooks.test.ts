import type { ActionResult, HumanPlugin } from '@humanjs/core';
import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHuman, type Human } from '../index';
import { PLAIN_SPOT } from '../internal/mock-actions';
import { mockScroller } from '../internal/mock-scroll';

/** A page whose only action worth the name is `goto`, which `fails` can make throw. */
function makePage(options: { fails?: boolean } = {}): Page {
  return {
    goto: options.fails
      ? vi.fn().mockRejectedValue(new Error('net::ERR_CONNECTION_REFUSED'))
      : vi.fn().mockResolvedValue(null),
    viewportSize: () => null,
  } as unknown as Page;
}

const broken = (hook: 'beforeAction' | 'afterAction' | 'onError'): HumanPlugin => ({
  name: 'broken',
  [hook]: () => {
    throw new Error('telemetry is down');
  },
});

describe('a plugin hook that throws', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const eventsOf = async (human: Human, act: () => Promise<void>) => {
    const recording = await human.record({ video: false }, act);
    return recording.timeline.events;
  };

  for (const hook of ['beforeAction', 'afterAction'] as const) {
    it(`does not change an action that works (${hook})`, async () => {
      const page = makePage();
      const human = await createHuman(page, { plugins: [broken(hook)] });
      const events = await eventsOf(human, () => human.goto('https://example.com'));
      expect(page.goto).toHaveBeenCalledTimes(1);
      expect(events).toHaveLength(1);
      expect(events[0]?.error).toBeUndefined();
    });
  }

  it('does not hide why an action failed (onError)', async () => {
    const human = await createHuman(makePage({ fails: true }), { plugins: [broken('onError')] });
    let caught: unknown;
    const events = await eventsOf(human, async () => {
      caught = await human.goto('https://example.com').catch((error: unknown) => error);
    });
    expect(String(caught)).toMatch(/ERR_CONNECTION_REFUSED/);
    expect(events).toHaveLength(1);
    expect(events[0]?.error).toMatch(/ERR_CONNECTION_REFUSED/);
  });

  it('is not taken for a failure of the action', async () => {
    const onError = vi.fn();
    const human = await createHuman(makePage(), {
      plugins: [broken('afterAction'), { name: 'watcher', onError }],
    });
    await human.goto('https://example.com');
    expect(onError).not.toHaveBeenCalled();
  });

  it('does not keep the plugins after it from being called', async () => {
    const watcher = { name: 'watcher', beforeAction: vi.fn(), afterAction: vi.fn() };
    const human = await createHuman(makePage(), {
      plugins: [broken('beforeAction'), broken('afterAction'), watcher],
    });
    await human.goto('https://example.com');
    expect(watcher.beforeAction).toHaveBeenCalledTimes(1);
    expect(watcher.afterAction).toHaveBeenCalledTimes(1);
  });

  it('is handled the same when it rejects', async () => {
    const human = await createHuman(makePage(), {
      plugins: [{ name: 'late', afterAction: () => Promise.reject(new Error('timed out')) }],
    });
    await expect(human.goto('https://example.com')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('is reported once per plugin and hook, naming both', async () => {
    const human = await createHuman(makePage(), {
      plugins: [broken('beforeAction'), { ...broken('afterAction'), name: 'other' }],
    });
    await human.goto('https://example.com');
    await human.goto('https://example.org');
    const messages = warn.mock.calls.map((call: unknown[]) => String(call[0]));
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatch(/"broken" threw in beforeAction/);
    expect(messages[1]).toMatch(/"other" threw in afterAction/);
  });

  it('still fails the session when it is install', async () => {
    const plugin: HumanPlugin = {
      name: 'misconfigured',
      install: () => {
        throw new Error('no API key');
      },
    };
    await expect(createHuman(makePage(), { plugins: [plugin] })).rejects.toThrow('no API key');
  });
});

describe('the value a plugin gets', () => {
  /** A page with one element that can be clicked, typed into and read. */
  function makeInteractivePage(): Page {
    const scroller = mockScroller({ viewport: 720, total: 3000 });
    return {
      locator: () => ({
        boundingBox: async () => ({ x: 100, y: 100, width: 40, height: 40 }),
        click: async () => undefined,
        focus: async () => undefined,
        pressSequentially: async () => undefined,
        selectOption: async () => ['pro'],
        evaluate: async () => ({ text: 'a secret in three words', tag: 'p', ...PLAIN_SPOT }),
      }),
      evaluate: scroller.evaluate,
      keyboard: { insertText: async () => undefined, type: async () => undefined },
      viewportSize: () => ({ width: 1280, height: 720 }),
    } as unknown as Page;
  }

  const resultsOf = async (act: (human: Human) => Promise<unknown>): Promise<ActionResult[]> => {
    const results: ActionResult[] = [];
    const human = await createHuman(makeInteractivePage(), {
      speed: 'instant',
      plugins: [{ name: 'spy', afterAction: (_action, result) => void results.push(result) }],
    });
    await act(human);
    return results;
  };

  it('is what a scroll, a read or a click returned', async () => {
    const [scrolled, read, clicked] = await resultsOf(async (human) => {
      await human.scroll({ by: 500 });
      await human.read('#intro');
      await human.click('#save');
    });
    expect(scrolled?.value).toEqual({ from: 0, to: 500, distance: 500, durationMs: 0 });
    expect(read?.value).toEqual({ words: 5, durationMs: 0, kind: 'prose' });
    expect(clicked?.value).toEqual({ target: { x: 120, y: 120 } });
  });

  it('is absent for everything else, and never carries text', async () => {
    const results = await resultsOf(async (human) => {
      await human.type('#password', 'hunter2');
      await human.paste('#password', 'hunter2');
      await human.selectOption('#plan', 'pro');
      await human.read('#intro');
    });
    expect(results.slice(0, 3).map((result) => 'value' in result)).toEqual([false, false, false]);
    expect(JSON.stringify(results)).not.toMatch(/hunter2|secret/);
  });
});
