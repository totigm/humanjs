import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHuman } from '../index';

/** A page three screens long that keeps what the pointer and the wheel did. */
const PAGE = `
  <style>body { margin: 0 } #below, #drop { margin-top: 1800px; width: 120px; height: 60px }</style>
  <button id="top">Top</button>
  <div id="below" draggable="true">Below</div>
  <div id="drop">Drop here</div>
  <div style="height: 900px"></div>
  <script>
    let scrolls = 0, belowWindow = 0, clicked = 0, dropped = '';
    addEventListener('scroll', () => scrolls++);
    addEventListener('mousemove', (e) => { if (e.clientY > innerHeight) belowWindow++; });
    below.onclick = () => clicked++;
    drop.ondragover = (e) => e.preventDefault();
    drop.ondrop = (e) => { e.preventDefault(); dropped = 'here'; };
  </script>`;

describe('a page as big as its window (integration)', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ args: ['--window-size=1000,700'] });
  });

  afterAll(async () => {
    await browser?.close();
  });

  beforeEach(async () => {
    const context = await browser.newContext({ viewport: null });
    page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.setContent(PAGE);
    return () => context.close();
  });

  it('scrolls to what is below, instead of jumping there', async () => {
    expect(page.viewportSize()).toBeNull();
    const human = await createHuman(page, { speed: 'fast', seed: 'window' });

    await human.click('#below');

    expect(await page.evaluate('clicked')).toBe(1);
    expect(await page.evaluate('scrolls')).toBeGreaterThan(5);
    expect(await page.evaluate('belowWindow')).toBe(0);
  });

  it.each(['fast', 'instant'] as const)(
    'drags to a target that is off screen (%s)',
    async (speed) => {
      const human = await createHuman(page, { speed, seed: 'window' });

      await human.drag('#below', '#drop');

      expect(await page.evaluate('dropped')).toBe('here');
      expect(await page.evaluate('belowWindow')).toBe(0);
    },
  );

  it('keeps every overshoot and misclick inside the window', async () => {
    const human = await createHuman(page, {
      speed: 'fast',
      seed: 'window',
      personality: {
        extends: 'fast',
        mouse: { overshootProbability: 1, misclickProbability: 1 },
      },
    });
    const { width, height } = await page.evaluate(() => ({
      width: innerWidth,
      height: innerHeight,
    }));
    await page.setContent(
      '<button style="position: fixed; right: 0; bottom: 0; width: 60px; height: 20px">Go</button>',
    );
    await human.move({ x: width / 2, y: height / 2 });
    const moves = vi.spyOn(page.mouse, 'move');

    await human.click('button');

    expect(moves.mock.calls.length).toBeGreaterThan(10);
    expect(moves.mock.calls.filter(([x, y]) => x > width || y > height)).toEqual([]);
  });

  it('sweeps only the lines of an embedded text that show in the window', async () => {
    await page.setContent('<iframe style="width: 600px; height: 3000px; border: 0"></iframe>');
    const frame = page.frameLocator('iframe');
    await frame.locator('body').evaluate((body) => {
      body.innerHTML = `<p>${'word '.repeat(4000)}</p>`;
    });
    const human = await createHuman(page, { speed: 'fast', seed: 'window' });
    const moves = vi.spyOn(page.mouse, 'move');

    await human.read(frame.locator('p'), { wpmMultiplier: 100 });

    expect(moves.mock.calls.length).toBeGreaterThan(0);
    const height = await page.evaluate(() => innerHeight);
    // The sweep of the last line may dip below it, by less than a line.
    expect(moves.mock.calls.filter(([, y]) => y > height + 20)).toEqual([]);
  });
});
