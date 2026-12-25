import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, type BrowserContextOptions, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHuman, type Human } from '../index';

/**
 * What a recording shows while the page scrolls. A screenshot is taken of the
 * place the page was at when it was asked for, so one that a scroll overtakes
 * has everything in the wrong place, what is fixed to the window included. The
 * page here has a bar fixed to its top edge: a picture without it there is one
 * of those.
 */

const VIEWPORT = { width: 800, height: 600 };
const BAR_HEIGHT = 40;

/** Stripes, so that no two positions look the same. */
const stripes = Array.from(
  { length: 200 },
  (_, i) => `<div style="height:20px;background:rgb(0,${(i * 7) % 200},${(i * 31) % 250})"></div>`,
).join('');
const PAGE = `<!doctype html><meta name="viewport" content="width=device-width">
  <body style="margin:0;padding-top:${BAR_HEIGHT}px">
  <div style="position:fixed;z-index:1;top:0;left:0;right:0;height:${BAR_HEIGHT}px;background:rgb(220,0,0)"></div>
  ${stripes}
  <button style="position:absolute;top:2500px;left:300px">Buy</button>
</body>`;

describe('recording while the page scrolls (integration)', () => {
  let browser: Browser;
  let page: Page;
  let temp: string;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    temp = await mkdtemp(join(tmpdir(), 'humanjs-scrolling-test-'));
    for (const name of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(name, temp);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await page?.context().close();
    await rm(temp, { recursive: true, force: true });
  });

  /** The pictures a recording of `flow` is made of, as they are on disk. */
  async function record(
    flow: (human: Human) => Promise<unknown>,
    context: BrowserContextOptions = {},
  ): Promise<Buffer[]> {
    page = await (await browser.newContext({ viewport: VIEWPORT, ...context })).newPage();
    await page.setContent(PAGE);
    const human = await createHuman(page, { seed: 'scrolling', cursor: false });
    const recording = await human.record(async () => {
      await flow(human);
    });
    const [dir = ''] = await readdir(temp);
    const names = (await readdir(join(temp, dir))).sort();
    const pictures = await Promise.all(names.map((name) => readFile(join(temp, dir, name))));
    await recording.dispose();
    return pictures;
  }

  /** How far down the fixed bar is in a picture, or `null` when it is not in it. */
  async function barOffsets(pictures: readonly Buffer[]): Promise<(number | null)[]> {
    const viewer = await page.context().newPage();
    const offsets: (number | null)[] = [];
    for (const picture of pictures) {
      const offset = await viewer.evaluate(async (base64) => {
        const image = new Image();
        image.src = `data:image/jpeg;base64,${base64}`;
        await image.decode();
        const canvas = new OffscreenCanvas(image.width, image.height);
        const pen = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
        pen.drawImage(image, 0, 0);
        const { data } = pen.getImageData(10, 0, 1, image.height);
        for (let y = 0; y < image.height; y++) {
          const [red = 0, green = 0, blue = 0] = data.subarray(4 * y);
          if (red > 150 && green < 60 && blue < 60) return y;
        }
        return null;
      }, picture.toString('base64'));
      offsets.push(offset);
    }
    return offsets;
  }

  /** Expects every picture to have the bar where it belongs. */
  async function expectNoneShifted(pictures: readonly Buffer[], atLeast: number): Promise<void> {
    const offsets = await barOffsets(pictures);
    expect(offsets.length).toBeGreaterThanOrEqual(atLeast);
    expect(offsets.filter((offset) => offset !== 0)).toEqual([]);
  }

  it('shows the page where it is while the wheel turns', async () => {
    const pictures = await record(async (human) => {
      for (let screen = 0; screen < 4; screen++) await human.scroll('natural');
    });
    await expectNoneShifted(pictures, 15);
  });

  it('shows the page where it is on the way to something to click', async () => {
    const pictures = await record((human) => human.click('role=button[name="Buy"]'));
    await expectNoneShifted(pictures, 15);
  });

  it('shows the page where it is under a finger', async () => {
    const pictures = await record((human) => human.scroll({ to: 1500 }), {
      hasTouch: true,
      isMobile: true,
    });
    await expectNoneShifted(pictures, 8);
  });

  it('shows the page where it is after it jumped', async () => {
    const pictures = await record(async (human) => {
      const taking = vi.spyOn(page, 'screenshot');
      for (let jump = 1; jump <= 8; jump++) {
        await human.sleep(200);
        await page.evaluate((top) => window.scrollTo(0, top), jump * 300);
        // A picture that the jump spoilt is taken again. By the time that one
        // more has begun, that one is there. A jump before it is would spoil it
        // too, and on a slow machine it takes more than 200 ms.
        const before = taking.mock.calls.length;
        await expect.poll(() => taking.mock.calls.length).toBeGreaterThanOrEqual(before + 2);
      }
      await human.sleep(200);
    });
    await expectNoneShifted(pictures, 8);
  });
});
