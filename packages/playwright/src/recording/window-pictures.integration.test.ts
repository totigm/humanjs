import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHuman, type Human } from '../index';
import { imageSize } from './image-size';

/**
 * A recording of a page as big as its window, which is what a browser a person
 * uses has. The browser can be zoomed, and the window resized.
 */

/**
 * The browser of Playwright 1.49, Chromium 131, sometimes ends itself when it is
 * recorded while it goes from site to site as fast as it can: in one or two of
 * twenty runs, at any window size, and never in sixty with a current one.
 */
const ENDS_ITSELF = createRequire(import.meta.url)('playwright/package.json').version === '1.49.0';

/** Taller than the window, with a red mark in the bottom right corner of it. */
const PAGE = `<!doctype html><body style="margin:0;height:4000px;background:linear-gradient(white,blue)">
  <div style="position:fixed;right:0;bottom:0;width:40px;height:40px;background:rgb(220,0,0)"></div>
  <p id="note" style="position:absolute;top:900px;width:150px;height:90px;margin:0">Note</p>
</body>`;

describe('recording a real window (integration)', () => {
  let context: BrowserContext;
  let page: Page;
  let profile: string;
  let temp: string;

  beforeAll(async () => {
    profile = await mkdtemp(join(tmpdir(), 'humanjs-window-profile-'));
    // The headless shell has no settings, and no zoom.
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      viewport: null,
      // Old versions of Playwright leave the bar about automation in. It comes a
      // moment after the first page, and makes that smaller.
      args: ['--window-size=800,600', '--disable-infobars'],
    });
  });
  afterAll(async () => {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  });
  beforeEach(async () => {
    temp = await mkdtemp(join(tmpdir(), 'humanjs-window-test-'));
    for (const name of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(name, temp);
    page = await context.newPage();
    await page.setContent(PAGE);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await page?.close();
    await rm(temp, { recursive: true, force: true });
  });

  /** The pictures a recording of `flow` is made of, as they are on disk. */
  async function record(flow: (human: Human) => Promise<unknown>): Promise<Buffer[]> {
    const human = await createHuman(page, { seed: 'window', speed: 'fast', cursor: false });
    const recording = await human.record(async () => {
      await flow(human);
    });
    const [dir = ''] = await readdir(temp);
    const names = (await readdir(join(temp, dir))).sort();
    const pictures = await Promise.all(names.map((name) => readFile(join(temp, dir, name))));
    await recording.dispose();
    return pictures;
  }

  const sizesOf = (pictures: readonly Buffer[]) => [
    ...new Set(
      pictures.map((picture) => {
        const { width, height } = imageSize(picture) ?? {};
        return `${width}x${height}`;
      }),
    ),
  ];

  /** What of the window is content, in pixels of the screen. */
  const windowSize = () =>
    page.evaluate(
      () =>
        `${Math.round(innerWidth * devicePixelRatio)}x${Math.round(innerHeight * devicePixelRatio)}`,
    );

  /** How many pictures do not have the mark in their bottom right corner. */
  async function countWithoutMark(pictures: readonly Buffer[]): Promise<number> {
    const viewer = await context.newPage();
    let without = 0;
    for (const picture of pictures) {
      const [red = 0, green = 0] = await viewer.evaluate(async (base64) => {
        const image = new Image();
        image.src = `data:image/jpeg;base64,${base64}`;
        await image.decode();
        const canvas = new OffscreenCanvas(image.width, image.height);
        const pen = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
        pen.drawImage(image, 0, 0);
        return [...pen.getImageData(image.width - 10, image.height - 10, 1, 1).data];
      }, picture.toString('base64'));
      if (!(red > 150 && green < 60)) without += 1;
    }
    await viewer.close();
    return without;
  }

  describe('in a browser that is zoomed', () => {
    let plainSize: string;

    beforeEach(async () => {
      plainSize = await windowSize();
    });
    afterEach(() => zoom(1));

    async function zoom(factor: number): Promise<void> {
      const settings = await context.newPage();
      await settings.goto('chrome://settings/appearance');
      await settings.evaluate(
        (to) =>
          new Promise<void>((resolve) => {
            const { chrome } = window as unknown as {
              chrome: { settingsPrivate: { setDefaultZoom(to: number, done: () => void): void } };
            };
            chrome.settingsPrivate.setDefaultZoom(to, resolve);
          }),
        factor,
      );
      await settings.close();
    }

    it.each([1.25, 0.8])('shows all of the window, and nothing else, at %d', async (factor) => {
      await zoom(factor);
      await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBeCloseTo(factor);

      const pictures = await record((human) => human.scroll({ by: 300 }));

      expect(pictures.length).toBeGreaterThan(3);
      expect(sizesOf(pictures)).toEqual([plainSize]);
      expect(await countWithoutMark(pictures)).toBe(0);
    });

    it('goes on through one screenshot after another', async () => {
      await zoom(1.25);
      await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBeCloseTo(1.25);

      const pictures = await record(async (human) => {
        for (let round = 0; round < 40; round++) await page.screenshot({ fullPage: true });
        await human.sleep(200);
        await page.evaluate(() => {
          document.body.style.background = 'black';
        });
        await human.sleep(200);
      });

      expect(sizesOf(pictures)).toEqual([plainSize]);
      // The one from before them, and the page as it was changed after.
      expect(pictures.length).toBeGreaterThan(1);
    });
  });

  it('shows the page where it is, whatever scrolls it', async () => {
    const pictures = await record(async (human) => {
      await human.scroll('natural');
      await page.mouse.move(200, 200);
      for (let turn = 0; turn < 30; turn++) {
        await page.mouse.wheel(0, 40);
        await human.sleep(20);
      }
    });
    expect(pictures.length).toBeGreaterThan(20);
    expect(await countWithoutMark(pictures)).toBe(0);
  });

  it('keeps the screenshots the flow takes out of the picture', async () => {
    const taken: Buffer[] = [];
    const pictures = await record(async (human) => {
      for (let round = 0; round < 5; round++) {
        await page.mouse.wheel(0, 30);
        taken.push(await human.screenshot({ fullPage: true }));
        await human.sleep(60);
        await page.locator('#note').screenshot();
        await human.sleep(60);
      }
    });
    expect(sizesOf(pictures)).toEqual([await windowSize()]);
    expect(await countWithoutMark(pictures)).toBe(0);
    expect(sizesOf(taken)).toEqual(['800x4000']);
  });

  it('shows the page where it is right after a screenshot of all of it', async () => {
    const pictures = await record(async (human) => {
      for (let round = 0; round < 12; round++) {
        await human.screenshot({ fullPage: true });
        for (let turn = 0; turn < 8; turn++) await page.mouse.wheel(0, round % 2 ? -40 : 40);
        await human.sleep(100);
      }
    });
    expect(pictures.length).toBeGreaterThan(20);
    expect(await countWithoutMark(pictures)).toBe(0);
  });

  it('follows a window that is resized', async () => {
    const browser = await context.newCDPSession(page);
    const { windowId, bounds } = await browser.send('Browser.getWindowForTarget');
    const before = await windowSize();
    let after = before;
    const resize = (width: number, height: number) =>
      browser.send('Browser.setWindowBounds', { windowId, bounds: { width, height } });
    try {
      const pictures = await record(async (human) => {
        await human.sleep(200);
        await resize(1000, 700);
        await expect.poll(windowSize).not.toBe(before);
        after = await windowSize();
        await human.sleep(400);
      });
      expect(sizesOf(pictures.slice(0, 1))).toEqual([before]);
      expect(sizesOf(pictures.slice(-1))).toEqual([after]);
    } finally {
      await resize(bounds.width ?? 800, bounds.height ?? 600);
    }
  });

  it('follows a page that is given a size of its own', async () => {
    const before = await windowSize();
    const pictures = await record(async (human) => {
      await human.sleep(200);
      await human.setViewportSize({ width: 500, height: 400 });
      await human.scroll({ by: 600 });
    });
    expect(sizesOf(pictures)).toEqual([before, '500x400']);
    expect(await countWithoutMark(pictures)).toBe(0);
  });

  describe('going from site to site', () => {
    let server: Server;

    beforeAll(async () => {
      server = createServer((_request, response) => {
        response.setHeader('content-type', 'text/html');
        response.end(PAGE);
      });
      await new Promise<void>((resolve) => server.listen(0, resolve));
    });
    afterAll(() => {
      server.close();
    });

    it.skipIf(ENDS_ITSELF)('goes on after a picture that a navigation overtook', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { port } = server.address() as AddressInfo;
      const human = await createHuman(page, { speed: 'instant', cursor: false });
      let flowEndedAt = 0;
      const recording = await human.record(async () => {
        for (let visit = 0; visit < 25; visit++) {
          await human.goto(`http://${visit % 2 ? '127.0.0.1' : 'localhost'}:${port}/${visit}`);
          await human.sleep(visit % 5);
        }
        await page.evaluate(() => {
          document.body.style.background = 'black';
        });
        flowEndedAt = Date.now();
      });
      const endedAfterMs = Date.now() - flowEndedAt;
      warn.mockRestore();

      const [dir = ''] = await readdir(temp);
      const names = (await readdir(join(temp, dir))).sort();
      const last = await readFile(join(temp, dir, names.at(-1) ?? ''));
      await recording.dispose();
      expect(endedAfterMs).toBeLessThan(5000);
      expect(sizesOf([last])).toEqual([await windowSize()]);
      expect(await countWithoutMark([last])).toBe(0);
    });
  });
});
