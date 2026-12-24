import type { Point } from '@humanjs/core';
import { type Browser, type BrowserContextOptions, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type CreateHumanOptions, createHuman, type Human } from '../index';

/**
 * Real-browser tests for targets inside something with a scrollbar of its own.
 *
 * What a person sees is the claim here: the list scrolls and the page does not
 * go anywhere, so the tests look at what moved as well as at what was clicked.
 */

const DESKTOP: BrowserContextOptions = { viewport: { width: 800, height: 600 } };
const PHONE: BrowserContextOptions = {
  viewport: { width: 390, height: 664 },
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 1,
};

const TRACK = `<script>
  window.hits = []; window.at = null; window.pageScrolls = 0; window.panelScrolls = 0;
  window.grabbed = null; window.dropped = null;
  const idAt = (x, y) => {
    const hit = document.elementsFromPoint(x, y).find((el) => el.dataset && el.dataset.id);
    return hit ? hit.dataset.id : null;
  };
  addEventListener('click', (e) => window.hits.push(e.target.dataset.id), true);
  addEventListener('mousemove', (e) => { window.at = { x: e.clientX, y: e.clientY }; }, true);
  addEventListener('mousedown', (e) => { window.grabbed = idAt(e.clientX, e.clientY); }, true);
  addEventListener('mouseup', (e) => { window.dropped = idAt(e.clientX, e.clientY); }, true);
  addEventListener('touchstart', (e) => { const t = e.touches[0]; window.grabbed = idAt(t.clientX, t.clientY); }, true);
  addEventListener('touchend', (e) => { const t = e.changedTouches[0]; window.dropped = idAt(t.clientX, t.clientY); }, true);
  addEventListener('scroll', (e) => {
    if (e.target === document) window.pageScrolls += 1; else window.panelScrolls += 1;
  }, true);
</script>`;

const rows = (count: number, more = '') =>
  Array.from(
    { length: count },
    (_, i) =>
      `<div data-id="${i}" style="height:40px;box-sizing:border-box;border:1px solid #ccc;${more}">Row ${i}</div>`,
  ).join('');

const list = (style: string, count = 40, more = '') =>
  `<div id="list" style="overflow-y:auto;width:300px;height:300px;${style}">${rows(count, more)}</div>`;

const HEAD = '<meta name="viewport" content="width=device-width, initial-scale=1">';
const html = (body: string) =>
  `<!doctype html><head>${HEAD}</head><body style="margin:0">${body}${TRACK}</body>`;

describe('targets inside a panel (integration)', () => {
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
    body: string,
    options: CreateHumanOptions = {},
    contextOptions: BrowserContextOptions = DESKTOP,
  ): Promise<Human> => {
    const context = await browser.newContext(contextOptions);
    page = await context.newPage();
    page.setDefaultTimeout(3000);
    await page.setContent(html(body));
    return createHuman(page, {
      speed: 'fast',
      seed: 'panels',
      cursor: false,
      personality: { extends: 'careful', mouse: { misclickProbability: 0 } },
      ...options,
    });
  };
  const read = <T>(name: string) => page.evaluate(`window.${name}`) as Promise<T>;
  const expectCursorKnown = async (human: Human) => {
    const real = await read<Point>('at');
    expect(Math.abs(human.cursorPosition.x - real.x)).toBeLessThan(1);
    expect(Math.abs(human.cursorPosition.y - real.y)).toBeLessThan(1);
  };

  it('scrolls the list to a row, and the page not at all', async () => {
    const human = await open(`${list('margin:100px')}<div style="height:4000px"></div>`);
    await human.click('[data-id="30"]');
    expect(await read('hits')).toEqual(['30']);
    expect(await read('pageScrolls')).toBe(0);
    // In steps that can be seen, and not in one jump.
    expect(await read<number>('panelScrolls')).toBeGreaterThan(3);
    await expectCursorKnown(human);
  });

  it('brings the list on screen before scrolling it', async () => {
    const human = await open(
      `<div style="height:1500px"></div>${list('')}<div style="height:2000px"></div>`,
    );
    await human.click('[data-id="25"]');
    expect(await read('hits')).toEqual(['25']);
    expect(await read<number>('panelScrolls')).toBeGreaterThan(3);
    await expectCursorKnown(human);
  });

  it('scrolls a board sideways to a column, and the column down to a card', async () => {
    const column = (from: number) =>
      `<div style="flex:none;width:260px;height:300px;overflow-y:auto">${Array.from(
        { length: 20 },
        (_, i) => `<div data-id="${from + i}" style="height:60px">Card</div>`,
      ).join('')}</div>`;
    const human = await open(
      `<div style="display:flex;overflow-x:auto;width:600px;height:320px;margin:50px">
        ${[0, 100, 200, 300, 400].map(column).join('')}
      </div><div style="height:3000px"></div>`,
    );
    await human.click('[data-id="415"]');
    expect(await read('hits')).toEqual(['415']);
    expect(await read('pageScrolls')).toBe(0);
    await expectCursorKnown(human);
  });

  it('scrolls an embedded document, and not the page around it', async () => {
    const human = await open(
      '<iframe id="f" style="margin:60px;border:0;width:400px;height:300px"></iframe><div style="height:4000px"></div>',
    );
    const frame = page.frames()[1];
    if (!frame) throw new Error('iframe did not attach');
    await frame.setContent(html(rows(60)));
    await human.click(page.frameLocator('#f').locator('[data-id="50"]'));
    expect(await frame.evaluate('window.hits')).toEqual(['50']);
    expect(await frame.evaluate('window.pageScrolls')).toBeGreaterThan(3);
    expect(await read('pageScrolls')).toBe(0);
  });

  it('leaves a list alone when the row is showing', async () => {
    const human = await open(`${list('margin:100px')}<div style="height:4000px"></div>`);
    await human.click('[data-id="3"]');
    expect(await read('hits')).toEqual(['3']);
    expect(await read('panelScrolls')).toBe(0);
  });

  it('scrolls the page sideways to a target off to the right', async () => {
    const human = await open(
      '<div style="width:3000px;height:200px"></div><button data-id="far" style="position:absolute;left:2200px;top:100px;width:160px;height:50px">Far</button>',
    );
    await human.click('[data-id="far"]');
    expect(await read('hits')).toEqual(['far']);
    expect(await read<number>('pageScrolls')).toBeGreaterThan(3);
    await expectCursorKnown(human);
  });

  describe('on a page that scrolls in its body', () => {
    // An app shell: the window never moves, `<body>` does.
    const SHELL =
      '<style>html { height: 100%; overflow: hidden } body { height: 100%; overflow: auto; position: relative }</style>';

    it('goes to a target as on any page, with the cursor staying where it was', async () => {
      const human = await open(
        `${SHELL}<div style="height:2000px"></div><button data-id="far" style="display:block;width:160px;height:50px">Far</button><div style="height:900px"></div>
        <script>
          window.before = 0;
          addEventListener('mousemove', () => { if (!document.body.scrollTop) window.before += 1; }, true);
        </script>`,
      );
      await human.click('[data-id="far"]');
      expect(await read('hits')).toEqual(['far']);
      expect(await read('before')).toBe(0);
      await expectCursorKnown(human);
    });

    it('keeps a raw drop point on what it was read from', async () => {
      const human = await open(
        `${SHELL}<div style="height:1000px"></div>
        <div data-id="card" style="width:100px;height:60px;background:#ccc">card</div>
        <div data-id="slot" style="position:absolute;left:400px;top:980px;width:120px;height:100px;background:#ccd">slot</div>
        <div style="height:1500px"></div>`,
      );
      const slot = await page.locator('[data-id="slot"]').boundingBox();
      await human.drag('[data-id="card"]', { x: (slot?.x ?? 0) + 60, y: (slot?.y ?? 0) + 50 });
      expect(await read('grabbed')).toBe('card');
      expect(await read('dropped')).toBe('slot');
    });
  });

  for (const speed of ['fast', 'instant'] as const) {
    it(`drags a row to one that has to be scrolled to (speed: ${speed})`, async () => {
      const human = await open(`${list('margin:100px')}<div style="height:4000px"></div>`, {
        speed,
      });
      await human.drag('[data-id="1"]', '[data-id="30"]');
      expect(await read('grabbed')).toBe('1');
      expect(await read('dropped')).toBe('30');
      expect(await read('pageScrolls')).toBe(0);
    });

    it(`does not scroll the page to a row the list hides just below the fold (speed: ${speed})`, async () => {
      const human = await open(`${list('margin:100px')}<div style="height:4000px"></div>`, {
        speed,
      });
      await human.drag('[data-id="1"]', '[data-id="14"]');
      expect(await read('grabbed')).toBe('1');
      expect(await read('dropped')).toBe('14');
      expect(await read('pageScrolls')).toBe(0);
    });

    it(`drags into a panel with a finger (speed: ${speed})`, async () => {
      const human = await open(
        `<div data-id="card" style="width:100px;height:60px;background:#ccc;touch-action:none">card</div>
        ${list('margin-top:40px')}<div style="height:4000px"></div>`,
        { speed },
        PHONE,
      );
      await human.drag('[data-id="card"]', '[data-id="30"]');
      expect(await read('grabbed')).toBe('card');
      expect(await read('dropped')).toBe('30');
    });

    it(`does not start a finger drag between rows that cannot both show (speed: ${speed})`, async () => {
      const human = await open(list('margin:20px', 40, 'touch-action:none'), { speed }, PHONE);
      await expect(human.drag('[data-id="1"]', '[data-id="30"]')).rejects.toThrow(
        /fit on the screen/,
      );
    });
  }

  it('taps a row a finger has to swipe to', async () => {
    const human = await open(
      `${list('margin:40px 20px')}<div style="height:4000px"></div>`,
      {},
      PHONE,
    );
    await human.click('[data-id="30"]');
    expect(await read('hits')).toEqual(['30']);
    expect(await read('pageScrolls')).toBe(0);
  });
});
