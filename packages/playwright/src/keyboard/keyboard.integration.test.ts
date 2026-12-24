import { inspect } from 'node:util';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  type CreateHumanOptions,
  careful,
  createHuman,
  type Human,
  type KeyOrChord,
  type Speed,
} from '../index';

/**
 * Real-browser tests for what the page receives from the keyboard: the events
 * a shortcut handler looks at, and the text that ends up in a field.
 */

const PAGE = `<!doctype html><body>
  <textarea id="first" style="width:300px;height:120px"></textarea>
  <input id="second">
  <script>
    window.keys = [];
    window.inserted = [];
    document.addEventListener('keydown', (e) => {
      window.keys.push([e.key, e.ctrlKey || e.metaKey, e.shiftKey]);
      if ((e.ctrlKey || e.metaKey) && 'sP+'.includes(e.key)) e.preventDefault();
    }, true);
    document.addEventListener('input', (e) => window.inserted.push(e.data), true);
  </script>
</body>`;

describe('keyboard (integration)', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => {
    await browser?.close();
  });
  afterEach(async () => {
    await page?.context().close();
  });

  const open = async (
    speed: Speed = 'fast',
    options: CreateHumanOptions & { html?: string; hasTouch?: boolean } = {},
  ): Promise<Human> => {
    const { html = PAGE, hasTouch = false, ...rest } = options;
    const context = await browser.newContext({ hasTouch });
    page = await context.newPage();
    await page.setContent(html);
    return createHuman(page, { personality: 'fast', seed: 'keyboard', speed, ...rest });
  };
  // The page keeps the shortcuts under test to itself, as an app would, so the
  // browser does not act on them too.
  const keys = () => page.evaluate('window.keys') as Promise<Array<[string, boolean, boolean]>>;
  const pressed = async () => (await keys()).filter(([key]) => !/^(Control|Meta|Shift)$/.test(key));

  describe('press', () => {
    it('types a letter in the case it was given', async () => {
      const human = await open();
      await page.focus('#second');
      await human.press('a');
      await human.press('A');
      await human.press('+');
      expect(await page.inputValue('#second')).toBe('aA+');
    });

    it('sends what a keyboard sends for a shortcut', async () => {
      const human = await open();
      await page.focus('#second');
      await human.press('Mod+S');
      await human.press('Mod+Shift+P');
      await human.press('Mod++');
      expect(await pressed()).toEqual([
        ['s', true, false],
        ['P', true, true],
        ['+', true, false],
      ]);
    });

    it('still selects all for clear', async () => {
      const human = await open();
      await page.fill('#second', 'something');
      await human.clear('#second');
      expect(await page.inputValue('#second')).toBe('');
    });

    describe('right after another key', () => {
      /** Moves its highlight a moment after an arrow key, and picks it on Enter. */
      const LISTBOX = `<!doctype html><input id="search" onkeydown="
          window.times.push(performance.now());
          if (event.key === 'ArrowDown') setTimeout(() => window.at++, 20);
          if (event.key === 'Enter') window.picked = window.at;
        "><script>window.times = []; window.at = 0;</script>`;
      const times = () => page.evaluate('window.times') as Promise<number[]>;

      for (const speed of ['human', 'fast'] as const satisfies readonly Speed[]) {
        it(`waits as long as between two keys of a word (${speed})`, async () => {
          const human = await open(speed, { html: LISTBOX, personality: 'careful' });
          await page.focus('#search');
          await human.press('ArrowDown');
          await human.press('ArrowDown');
          await human.press('Enter');
          expect(await page.evaluate('window.picked')).toBe(2);
          const [first = 0, second = 0, third = 0] = await times();
          const { baseDelayMs, delayJitter } = careful.typing;
          const least =
            baseDelayMs * (1 - delayJitter) * careful.speed * (speed === 'fast' ? 0.5 : 1);
          expect(second - first).toBeGreaterThanOrEqual(least - 1);
          expect(third - second).toBeGreaterThanOrEqual(least - 1);
        });
      }
    });

    it('takes Enter after typed or pasted text for one more key', async () => {
      const human = await open('human', { personality: 'careful' });
      await page.evaluate(() => {
        const seen = window as unknown as { log: Array<[string, number]> };
        seen.log = [];
        for (const type of ['keydown', 'input'])
          document.addEventListener(type, (event) => {
            seen.log.push([(event as KeyboardEvent).key ?? type, performance.now()]);
          });
      });
      const least = careful.typing.baseDelayMs * (1 - careful.typing.delayJitter);
      for (const act of ['type', 'paste'] as const) {
        await human[act]('#first', 'ok');
        await human.press('Enter');
        const log = (await page.evaluate('window.log')) as Array<[string, number]>;
        const enter = log.map(([key]) => key).lastIndexOf('Enter');
        expect((log[enter]?.[1] ?? 0) - (log[enter - 1]?.[1] ?? 0)).toBeGreaterThanOrEqual(
          least - 1,
        );
      }
    });

    it('takes Enter after a date for one more key', async () => {
      const human = await open('human', {
        personality: 'careful',
        html: `<input id="due" type="date" oninput="window.set = performance.now()"
          onkeydown="window.entered = performance.now()">`,
      });
      await human.type('#due', '2026-02-02');
      await human.press('Enter');
      const least = careful.typing.baseDelayMs * (1 - careful.typing.delayJitter);
      expect(await page.evaluate('window.entered - window.set')).toBeGreaterThanOrEqual(least - 1);
    });

    it('rejects a chord without a key', async () => {
      const human = await open();
      await expect(human.press('++' as KeyOrChord)).rejects.toThrow(/Invalid key/);
    });
  });

  describe('type', () => {
    it('types an emoji as one character', async () => {
      const human = await open();
      await human.type('#second', 'ok 🎉👩‍🚀🇦🇷 é');
      expect(await page.inputValue('#second')).toBe('ok 🎉👩‍🚀🇦🇷 é');
      expect(await page.evaluate('window.inserted')).toEqual([
        'o',
        'k',
        ' ',
        '🎉',
        '👩‍🚀',
        '🇦🇷',
        ' ',
        'é',
      ]);
    });

    for (const speed of ['fast', 'instant'] as const satisfies readonly Speed[]) {
      it(`presses Enter once per line break (${speed})`, async () => {
        const human = await open(speed);
        await human.type('#first', 'one\r\ntwo\nthree\rfour');
        expect(await page.inputValue('#first')).toBe('one\ntwo\nthree\nfour');
      });

      it(`moves to the next field at a tab (${speed})`, async () => {
        const human = await open(speed);
        await human.type('#first', 'one\ttwo');
        expect(await page.inputValue('#first')).toBe('one');
        expect(await page.inputValue('#second')).toBe('two');
        expect((await keys()).filter(([key]) => key === 'Tab')).toHaveLength(1);
      });
    }
  });

  describe('into a field whose value is picked', () => {
    const VALUES = [
      ['date', '2026-02-02', '2027-11-30'],
      ['time', '13:45', '07:05'],
      ['month', '2026-02', '2027-11'],
      ['week', '2026-W06', '2027-W48'],
      ['datetime-local', '2026-02-02T13:45', '2027-11-30T07:05'],
      ['color', '#ff8800', '#0088ff'],
    ] as const;

    for (const [type, first, second] of VALUES) {
      for (const speed of ['fast', 'instant'] as const satisfies readonly Speed[]) {
        it(`sets a ${type}, and refuses what it cannot take (${speed})`, async () => {
          const human = await open(speed, { html: `<input id="field" type="${type}">` });
          await human.type('#field', first);
          expect(await page.inputValue('#field')).toBe(first);
          await human.paste('#field', second);
          expect(await page.inputValue('#field')).toBe(second);
          for (const act of ['type', 'paste'] as const) {
            await expect(human[act]('#field', 'whenever')).rejects.toThrow(
              `Malformed value for a ${type} input`,
            );
          }
          expect(await page.inputValue('#field')).toBe(second);
        });
      }
    }
  });

  describe('when the page goes away in the middle', () => {
    const TYPED = 'k3ep-this-one';
    /** A page that is gone by the time the browser is done with a key. */
    const leaving = (field: string, event: string) =>
      `<!doctype html>${field}<script>
        document.querySelector('input').addEventListener('${event}', () => alert('leaving'));
      </script>`;
    const FIELDS = [
      ['type', '<input id="field" type="password">', 'beforeinput', TYPED],
      ['paste', '<input id="field" type="password">', 'beforeinput', TYPED],
      ['type', '<input id="field" type="date">', 'input', '2026-02-02'],
    ] as const;

    for (const speed of ['fast', 'instant'] as const satisfies readonly Speed[]) {
      for (const [act, field, event, text] of FIELDS) {
        it(`does not repeat the text in the error: ${act} into ${field} (${speed})`, async () => {
          const reported: unknown[] = [];
          const human = await open(speed, {
            html: leaving(field, event),
            plugins: [
              { name: 'reporter', onError: (action, error) => void reported.push(action, error) },
            ],
          });
          page.on('dialog', () => page.close());

          const recorded = await human
            .record(async () => {
              const error = await human[act]('#field', text).then(
                () => undefined,
                (thrown: unknown) => thrown,
              );
              expect(error).toBeInstanceOf(Error);
              reported.push(error);
            })
            .catch((thrown: unknown) => thrown);
          expect(reported).toHaveLength(3);
          reported.push(recorded);
          for (const value of reported) {
            expect(inspect(value, { depth: null, showHidden: true })).not.toContain(text);
          }
        });
      }
    }
  });

  describe('into a field that holds something', () => {
    const TEXT = 'a value that is longer than the field it is in';
    const FIELD = `<input id="field" value="${TEXT}" style="width:150px">`;

    it('goes at the end, wherever the click landed', async () => {
      for (const seed of [1, 2, 3, 4]) {
        const human = await open('fast', { html: FIELD, personality: 'distracted', seed });
        await human.paste('#field', '!');
        expect(await page.inputValue('#field')).toBe(`${TEXT}!`);
        await page.context().close();
      }
    });

    it('goes at the end after a tap', async () => {
      const human = await open('fast', { html: FIELD, hasTouch: true });
      expect(human.pointer).toBe('touch');
      await human.type('#field', '!');
      expect(await page.inputValue('#field')).toBe(`${TEXT}!`);
    });

    it('leaves the caret alone after a click that never reached the field', async () => {
      const human = await open('fast', {
        html: `<div id="editor" contenteditable style="width:200px">${TEXT}</div>
          <div id="cover" style="position:absolute;inset:0 0 auto;height:120px"></div>
          <input id="other" value="12" style="position:absolute;top:200px;width:60px">`,
      });
      page.setDefaultTimeout(500);
      await expect(human.type('#editor', 'x')).rejects.toThrow(/intercepts pointer events/);
      await human.click('#other');
      await human.press('3');
      expect(await page.textContent('#editor')).toBe(TEXT);
      expect(await page.inputValue('#other')).toContain('3');
    });

    for (const speed of ['fast', 'instant'] as const satisfies readonly Speed[]) {
      it(`replaces what the page selects on click (${speed})`, async () => {
        const human = await open(speed, {
          html: '<input id="quantity" value="1" onclick="this.select()">',
        });
        await human.type('#quantity', '5');
        expect(await page.inputValue('#quantity')).toBe('5');
      });
    }
  });
});
