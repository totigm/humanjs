import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHuman, type Human, type PersonalityConfig } from '../index';

/**
 * An exported test asserts what a field held after the recorded input. So that
 * has to be the truth, has to hold again on the next run, and must not be a way
 * around password masking.
 */

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

describe('field values in a recording (integration)', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    await browser?.close();
  });

  async function record(
    html: string,
    flow: (human: Human) => Promise<void>,
    options: { personality?: PersonalityConfig; captureInputs?: boolean } = {},
  ) {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.setContent(html);
      const seenByPlugins: unknown[] = [];
      const human = await createHuman(page, {
        speed: 'fast',
        seed: 'field-value',
        cursor: false,
        personality: options.personality,
        plugins: [{ name: 'watch', afterAction: (...args) => void seenByPlugins.push(args) }],
      });
      const { timeline } = await human.record(
        { video: false, captureInputs: options.captureInputs },
        () => flow(human),
      );
      return { events: timeline.events, seen: JSON.stringify(seenByPlugins) };
    } finally {
      await context.close();
    }
  }

  it('are what the page made of the text, and go to the timeline alone', async () => {
    const { events, seen } = await record(
      '<input id="code" oninput="value = value.toUpperCase()">',
      async (human) => {
        await human.type('#code', 'abc');
        await human.clear('#code');
        await human.paste('#code', 'xyz');
      },
    );
    expect(events.map((e) => [e.type, e.inputValue, e.fieldValue])).toEqual([
      ['type', 'abc', 'ABC'],
      ['clear', undefined, undefined],
      ['paste', 'xyz', 'XYZ'],
    ]);
    expect(seen).not.toMatch(/abc|xyz/i);
  });

  const UNKNOWN: readonly [string, string][] = [
    ['already had text', '<input id="f" value="Dear ">'],
    ['has no value to speak of', '<div id="f" contenteditable>&nbsp;</div>'],
    ['is a password', '<input id="f" type="password">'],
    ['becomes a password', `<input id="f" oninput="this.type = 'password'">`],
    ['goes away', '<input id="f" oninput="if (value.length > 3) this.remove()">'],
  ];

  for (const [what, html] of UNKNOWN) {
    it(`are left out when the field ${what}`, async () => {
      const { events } = await record(html, (human) => human.type('#f', 'text'));
      expect(events).toHaveLength(1);
      expect(events[0]?.error).toBeUndefined();
      expect(events[0]).not.toHaveProperty('fieldValue');
    });
  }

  it('are left out when the run decides them, or nobody wanted input recorded', async () => {
    const sloppy = {
      extends: 'careful',
      typing: { typoProbability: 1, typoCorrectionProbability: 0 },
    } as const;
    const type = (human: Human) => human.type('#f', 'text');
    for (const options of [{ personality: sloppy }, { captureInputs: false }]) {
      const { events } = await record('<input id="f">', type, options);
      expect(events[0]).not.toHaveProperty('fieldValue');
    }
  });
});
