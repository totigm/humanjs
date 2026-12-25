import { readdir } from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connect, serve, type TestServer, type TestSite, type ToolAnswer } from './testing';

/**
 * Whether an image larger than the window keeps emulated forced colors
 * depends on the browser: Chromium 156 does, 159 does not. These tests hold
 * for both. Only a browser of the second kind can make them fail.
 */

const OWN = '34,68,102';
const FORCED = '255,255,255';
const TALL = 3000;

let site: TestSite;
let server: TestServer;

beforeAll(async () => {
  site = await serve({
    '/': `<title>Tall</title><style>body { margin: 0; background: #246 }</style>
      <div id="tall" style="height: ${TALL}px"></div>`,
  });
});
afterAll(() => site.close());
beforeEach(async () => {
  server = await connect();
  await server.call('human_goto', { url: site.url });
});
afterEach(() => server.close());

/** Height of the image in `answer`, and the color it has at its top and bottom. */
async function look({ content }: ToolAnswer): Promise<string> {
  const image = content.find((block) => block.type === 'image');
  if (image?.type !== 'image') throw new Error('The answer has no image.');
  const { value } = await server.sessions.run(undefined, ({ page }) =>
    page.evaluate(async (data) => {
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes]));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
      context.drawImage(bitmap, 0, 0);
      const colorAt = (y: number) => context.getImageData(400, y, 1, 1).data.slice(0, 3).join();
      return `${bitmap.height}px ${colorAt(5)} ${colorAt(bitmap.height - 5)}`;
    }, image.data),
  );
  return value;
}

/** What the page can tell about its own state. */
async function state() {
  const { value } = await server.sessions.run(undefined, ({ page }) =>
    page.evaluate(() => ({
      scrollY,
      window: [innerWidth, innerHeight],
      forced: matchMedia('(forced-colors: active)').matches,
      dark: matchMedia('(prefers-color-scheme: dark)').matches,
      elements: document.querySelectorAll('*').length,
    })),
  );
  return value;
}

describe('human_screenshot of more than the window', () => {
  it.each([
    ['a full page', { fullPage: true }],
    ['a tall element', { selector: '#tall' }],
  ])('shows %s in forced colors, or says that it cannot', async (_, args) => {
    const { call, outputDir } = server;
    await call('human_emulate_media', { forcedColors: 'active', colorScheme: 'light' });
    await server.sessions.run(undefined, ({ page }) => page.evaluate(() => scrollTo(0, 700)));
    const before = await state();

    const shot = await call('human_screenshot', { ...args, filename: 'tall.png' });
    if (shot.isError) {
      expect(shot.text).toContain('forced colors');
      expect(shot.text).toContain('human_scroll');
      expect(await readdir(outputDir)).toEqual([]);
    } else {
      expect(await look(shot)).toBe(`${TALL}px ${FORCED} ${FORCED}`);
    }

    expect(await state()).toEqual({ ...before, scrollY: expect.any(Number) });
    if ('fullPage' in args) expect((await state()).scrollY).toBe(700);
    expect(await look(await call('human_screenshot'))).toBe(`600px ${FORCED} ${FORCED}`);
  });

  it('is what it always was without forced colors', async () => {
    const { call } = server;
    expect(await look(await call('human_screenshot', { fullPage: true }))).toBe(
      `${TALL}px ${OWN} ${OWN}`,
    );
    await call('human_emulate_media', { forcedColors: 'active' });
    await call('human_emulate_media', { forcedColors: 'system' });
    expect(await look(await call('human_screenshot', { fullPage: true }))).toBe(
      `${TALL}px ${OWN} ${OWN}`,
    );
  });
});
