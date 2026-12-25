import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHuman, type Human } from '../index';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

/**
 * A recording's files are meant to be shared: a JSON timeline, a spec to
 * commit. So a password must stay out of them however the field is built, not
 * only when it is a plain `<input type="password">` already on the page.
 */

const SECRET = 'hunter2';

/** Where the forms below lead to: a sign-in that asks for the password on its own page. */
const NEXT_PAGE = '<input type="password" autofocus>';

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
      // A real address, so that a page can submit a form and go somewhere.
      await context.route('http://app.test/**', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: route.request().url().includes('next') ? NEXT_PAGE : html,
        }),
      );
      await page.goto('http://app.test/');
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
    ['a one-time code', '#pw', '<input id="pw" autocomplete="one-time-code">'],
    ['a card number', '#pw', '<input id="pw" autocomplete="section-pay billing cc-number">'],
    ['a card security code', '#pw', '<input id="pw" autocomplete="cc-csc">'],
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

  /** Text that starts in an ordinary field and ends in one for passwords. */
  const MOVING_ON: readonly [string, string, string][] = [
    [
      'a tab moves on to it',
      `bob\t${SECRET}`,
      '<input id="user"><input type="password"><input id="after">',
    ],
    [
      'a tab moves on to it, and the last field is an ordinary one',
      `bob\t${SECRET}\tthanks`,
      '<input id="user"><input type="password"><input id="after">',
    ],
    [
      'the page moves on to it on Enter',
      `bob\n${SECRET}`,
      `<input id="user" onkeydown="if (event.key === 'Enter') this.nextSibling.focus()"><input type="password">`,
    ],
    [
      'the page moves on to it once the first field is full',
      `bob${SECRET}`,
      '<input id="user" oninput="if (value.length === 3) this.nextSibling.focus()"><input type="password">',
    ],
    [
      'it is in a component',
      `bob\t${SECRET}`,
      `<input id="user"><my-field></my-field><script>
        document.querySelector('my-field').attachShadow({ mode: 'open' }).innerHTML =
          '<input type="password">';
      </script>`,
    ],
    [
      'it is in a component that keeps it to itself',
      `bob\t${SECRET}`,
      `<input id="user"><my-field></my-field><script>
        document.querySelector('my-field').attachShadow({ mode: 'closed' }).innerHTML =
          '<input type="password">';
      </script>`,
    ],
    [
      'it is in a frame',
      `bob\t${SECRET}`,
      `<input id="user"><iframe srcdoc="<input type='password'>"></iframe>`,
    ],
    [
      'it is on the next page',
      `bob\n${SECRET}`,
      '<form action="/next"><input id="user" name="user"></form>',
    ],
    [
      'it is on the next page, and a script opens it',
      `bob\n${SECRET}`,
      `<form action="/next"><input id="user" name="user"></form><script>
        document.querySelector('#user').onkeydown = (event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          document.querySelector('form').submit();
        };
      </script>`,
    ],
  ];

  const MOVING_ON_AT = MOVING_ON.flatMap((moving) =>
    (['fast', 'instant'] as const).map((speed) => [speed, ...moving] as const),
  );
  for (const [speed, how, text, html] of MOVING_ON_AT) {
    it(`leaves out all of a text that goes on into a password field: ${how} (${speed})`, async () => {
      const { events, json } = await recordOn(html, speed, async (human, page) => {
        await human.type('#user', text);
        // The rest of it has to have got there, or this proves nothing.
        const focused = async (): Promise<string> => {
          for (const frame of page.frames()) {
            const held = await frame.evaluate(() => {
              const inputs = [...document.querySelectorAll('input')];
              const inner = document.querySelector('my-field')?.shadowRoot?.querySelector('input');
              return [...inputs, inner].map((input) => input?.value ?? '').join(' ');
            });
            if (held.includes(SECRET)) return held;
          }
          return '';
        };
        // Not asked where the test cannot look, or where keys pressed while the
        // next page loads may have been lost.
        if (html.includes('/next')) await page.waitForURL('**/next**');
        else if (!html.includes('closed')) expect(await focused()).toContain(SECRET);
      });
      expect(events[0]?.params.length).toBe(text.length);
      expect(json).not.toContain(SECRET);
    });
  }

  it('leaves a password out when submitting it takes the page away', async () => {
    const html = '<form action="/next"><input id="pw" type="password"></form>';
    for (const speed of ['fast', 'instant'] as const) {
      const { events, json } = await recordOn(html, speed, async (human, page) => {
        await human.type('#pw', `${SECRET}\n`);
        await page.waitForURL('**/next**');
      });
      expect(events).toHaveLength(1);
      expect(json).not.toContain(SECRET);
    }
  });

  const PLAIN: readonly [string, string, string][] = [
    ['two ordinary fields', 'Ada\tLovelace', '<input id="f"><input>'],
    ['several lines', 'one\ntwo', '<textarea id="f"></textarea><input type="password">'],
    ['a search that opens another page', 'shoes\n', '<form action="/next"><input id="f"></form>'],
    [
      'a form the page handles itself',
      'red\ngreen',
      '<form onsubmit="event.preventDefault()"><input id="f"></form>',
    ],
    ['a field followed by a password', 'bob\t', '<input id="f"><input type="password">'],
    ['a rich text editor', 'one\ntwo', '<div id="f" contenteditable style="height:40px"></div>'],
  ];

  for (const [what, text, html] of PLAIN) {
    it(`still records the text of ${what}`, async () => {
      const { events } = await recordOn(html, 'fast', async (human, page) => {
        await human.type('#f', text);
        if (html.includes('/next')) await page.waitForURL('**/next**');
      });
      expect(events[0]?.inputValue).toBe(text);
    });
  }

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
