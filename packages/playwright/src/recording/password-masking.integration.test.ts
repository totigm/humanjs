import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHuman, type Human } from '../index';

/**
 * A recording's files are meant to be shared: a JSON timeline, a spec to
 * commit. So a password must stay out of them however the field is built, not
 * only when it is a plain `<input type="password">` already on the page.
 */

const SECRET = 'hunter2';

describe('password masking (integration)', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    await browser?.close();
  });

  async function recordOn(
    html: string,
    speed: 'fast' | 'instant',
    flow: (human: Human, page: Page) => Promise<void>,
  ) {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      page.setDefaultTimeout(5000);
      await page.setContent(html);
      const human = await createHuman(page, { speed, seed: 'masking' });
      const recording = await human.record({ video: false }, () => flow(human, page));
      const values = await page.evaluate(() =>
        [...document.querySelectorAll('input')].map((input) => input.value),
      );
      return {
        events: recording.timeline.events,
        json: JSON.stringify(recording.timeline),
        values,
      };
    } finally {
      await context.close();
    }
  }

  const FIELDS: readonly [string, string, string][] = [
    [
      'one that appears after the action has started',
      '#pw',
      `<script>setTimeout(() => {
        document.body.innerHTML = '<input id="pw" type="password">';
      }, 1500)</script>`,
    ],
    [
      'one with its password showing',
      '#pw',
      '<input id="pw" type="text" autocomplete="current-password">',
    ],
    ['one reached through its label', 'label', '<label>Password <input type="password"></label>'],
  ];

  for (const speed of ['fast', 'instant'] as const) {
    for (const [name, target, html] of FIELDS) {
      // Instant mode types into the element it was given, and a label takes no
      // text: only the humanized click moves focus on to the input.
      if (speed === 'instant' && target === 'label') continue;

      it(`keeps the value out of the timeline for ${name} (${speed})`, async () => {
        const { events, json, values } = await recordOn(html, speed, async (human) => {
          await human.type(target, SECRET);
        });
        expect(values).toEqual([SECRET]);
        expect(json).not.toContain(SECRET);
        expect(events[0]?.params.length).toBe(SECRET.length);
      });
    }
  }

  it('masks a pasted password too', async () => {
    const { json, values } = await recordOn(FIELDS[0]?.[2] ?? '', 'fast', async (human) => {
      await human.paste('#pw', SECRET);
    });
    expect(values).toEqual([SECRET]);
    expect(json).not.toContain(SECRET);
  });

  it('leaves the value out when the field never turned up', async () => {
    const { events, json } = await recordOn('<p>nothing here</p>', 'fast', async (human, page) => {
      page.setDefaultTimeout(300);
      await human.type('#pw', SECRET).catch(() => undefined);
    });
    expect(events[0]?.error).toBeDefined();
    expect(json).not.toContain(SECRET);
  });

  it('still records ordinary fields, including an empty value', async () => {
    const { events } = await recordOn('<input id="city">', 'fast', async (human) => {
      await human.type('#city', 'Rosario');
      await human.type('#city', '');
    });
    expect(events.map((e) => e.inputValue)).toEqual(['Rosario', '']);
  });
});
