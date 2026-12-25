import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type CreateHumanOptions, createHuman, type Human } from '../index';

/**
 * Real-browser tests for `human.read`: what counts as readable, and where the
 * cursor goes while it reads. Line geometry only exists in a browser that laid
 * the text out.
 */

const VIEWPORT = { width: 800, height: 600 };

const TRACK = `<script>
  window.moves = [];
  document.addEventListener('mousemove', (e) => window.moves.push([e.clientX, e.clientY]), true);
</script>`;

const cells = (rows: number, columns: number) =>
  Array.from(
    { length: rows },
    (_, r) =>
      `<tr>${Array.from({ length: columns }, (_, c) => `<td style="padding:4px 20px">r${r} c${c}</td>`).join('')}</tr>`,
  ).join('');

describe('read (integration)', () => {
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

  const open = async (html: string, options: CreateHumanOptions = {}): Promise<Human> => {
    const context = await browser.newContext({ viewport: VIEWPORT });
    page = await context.newPage();
    page.setDefaultTimeout(1000); // the refusals below wait this long, by design
    await page.setContent(`<!doctype html><body style="margin:0">${html}${TRACK}</body>`);
    return createHuman(page, { personality: 'fast', seed: 'read', speed: 'fast', ...options });
  };
  const moves = () => page.evaluate('window.moves') as Promise<Array<[number, number]>>;

  it('fails with the error Playwright gives when the target is missing or ambiguous', async () => {
    const human = await open('<p>one</p><p>two</p>');
    await expect(human.read('#typo')).rejects.toThrow(/Timeout 1000ms exceeded/);
    await expect(human.read('p')).rejects.toThrow(/strict mode violation/);
  });

  it('reads the text of an SVG, and detects code by its tag', async () => {
    const human = await open(
      '<svg id="chart" width="200" height="40"><text y="20">Revenue by month</text></svg><pre id="code">let a</pre>',
      { speed: 'instant' },
    );
    expect(await human.read('#chart')).toMatchObject({ words: 3, kind: 'prose' });
    expect(await human.read('#code')).toMatchObject({ words: 2, kind: 'code' });
  });

  it('dwells without moving for an element that is attached and has no box', async () => {
    const human = await open('<p id="hidden" style="display:none">four words of text</p>');
    const result = await human.read('#hidden');
    expect(result.words).toBe(4);
    expect(result.durationMs).toBeGreaterThan(0);
    expect(await moves()).toEqual([]);
  });

  it('sweeps only the lines that are on screen', async () => {
    const lines = Array.from({ length: 100 }, (_, i) => `<p style="margin:0">line ${i}</p>`).join(
      '',
    );
    const human = await open(
      `<div id="list" style="position:absolute;left:50px;top:200px;height:150px;width:300px;overflow:auto">${lines}</div>`,
    );
    await page.locator('#list').evaluate((element) => {
      element.scrollTop = 400;
    });
    await human.move({ x: 60, y: 210 });
    await page.evaluate('window.moves.length = 0');
    await human.read('#list');
    const ys = (await moves()).map(([, y]) => y);
    expect(ys.length).toBeGreaterThan(20);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(195);
    expect(Math.max(...ys)).toBeLessThanOrEqual(355);
  });

  it('sweeps the lines of an element in a frame, and only those on screen', async () => {
    const lines = Array.from({ length: 25 }, (_, i) => `<p style="margin:0">line ${i}</p>`).join(
      '',
    );
    const inner = `<body style="margin:0"><div id="text" style="width:200px">${lines}</div>${TRACK}`;
    const human = await open(
      `<iframe style="position:absolute;left:300px;top:400px;width:300px;height:600px;border:0"
        srcdoc="${inner.replaceAll('"', '&quot;')}"></iframe>`,
    );
    const text = page.frameLocator('iframe').locator('#text');
    await human.move({ x: 310, y: 410 });
    await human.read(text);
    const swept = await text.evaluate(
      () => (window as unknown as { moves: Array<[number, number]> }).moves,
    );
    const ys = swept.map(([, y]) => y);
    expect(ys.length).toBeGreaterThan(20);
    // 200px of the frame are above the lower edge of the window.
    expect(Math.max(...ys)).toBeGreaterThan(150);
    expect(Math.max(...ys)).toBeLessThanOrEqual(200);
    expect(human.cursorPosition.x).toBeGreaterThan(300);
    expect(human.cursorPosition.y).toBeGreaterThan(550);
  });

  it('only dwells when none of the text is on screen', async () => {
    const human = await open(
      '<p id="far" style="position:absolute;top:3000px">far below the fold</p>',
    );
    expect((await human.read('#far')).words).toBe(4);
    expect(await moves()).toEqual([]);
  });

  it('takes the time it planned over a table, however many cells it has', async () => {
    const human = await open(`<table id="table">${cells(16, 5)}</table>`);
    const startedAt = performance.now();
    const { durationMs } = await human.read('#table');
    const elapsed = performance.now() - startedAt;
    const swept = await moves();
    // One move per frame is all a browser takes. Before this was bounded there
    // were 60 per cell, 4800 in all.
    expect(swept.length).toBeLessThanOrEqual(Math.ceil(durationMs / (1000 / 60)) + 1);
    expect(swept.length).toBeGreaterThan(80);
    // Generous, for a busy machine: unbounded, it took over ten times as long.
    expect(elapsed).toBeLessThan(durationMs * 2);
  });
});
