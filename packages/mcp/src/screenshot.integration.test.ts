import { sleep } from '@humanjs/playwright';
import { openPersonsBrowser, type PersonsBrowser, type PersonsTab } from '@humanjs/testing';
import { chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpEnv } from './env';
import { connect, serve, type TestServer, type TestSite, type ToolAnswer } from './testing';

/**
 * Whether an agent can click by what it sees, in a window whose browser is
 * zoomed, or whose screen has more than one pixel per CSS pixel. "The person"
 * is a Chromium with a temporary home folder.
 */

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Where the mark is in most pages, and the only thing in any of them that is blue. */
const MARK: Box = { x: 100, y: 900, width: 200, height: 100 };
const ONLY_THE_MARK: Box = { ...MARK, x: 0, y: 0 };
const mark = (left: number) =>
  `<div id="mark" style="position: absolute; left: ${left}px; top: ${MARK.y}px;
    width: ${MARK.width}px; height: ${MARK.height}px; background: rgb(0, 0, 255)"></div>`;

/** A page that keeps what it notices: the clicks, and each width it was given. */
const html = (body: string, dir = 'ltr') =>
  `<!doctype html><html dir="${dir}"><style>body { margin: 0 }</style>${body}<script>
    hits = []; widths = [];
    addEventListener('click', ({ target }) => hits.push(target.id));
    addEventListener('resize', () => widths.push(innerWidth));
  </script>`;

const PAGES = {
  '/': html(`<div style="height: 2000px"></div>${mark(MARK.x)}
    <div id="hidden" style="display: none">Hidden</div>`),
  // In the middle, so that it moves when the scrollbar goes away.
  '/tall': html(`<div style="height: 700px"></div>
    <div id="mark" style="width: 300px; height: 1500px; margin: auto; background: rgb(0, 0, 255)"></div>`),
  '/wide': html(`<div style="width: 3000px; height: 2000px"></div>${mark(1500)}`),
  // It starts at its right end, and is scrolled from there to numbers below 0.
  '/right-to-left': html(`<div style="width: 3000px; height: 2000px"></div>${mark(-1500)}`, 'rtl'),
};

let site: TestSite;
beforeAll(async () => {
  site = await serve(PAGES);
});
afterAll(() => site.close());

/** The size of an image, and where in it the blue is. */
async function look(viewer: Page, { content, text }: ToolAnswer) {
  const image = content.find((block) => block.type === 'image');
  if (image?.type !== 'image') throw new Error(`The answer has no image: ${text}`);
  return viewer.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes]));
    const { width, height } = bitmap;
    const canvas = new OffscreenCanvas(width, height);
    const pen = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
    pen.drawImage(bitmap, 0, 0);
    const colors = pen.getImageData(0, 0, width, height).data;
    let [left, top, right, bottom] = [width, height, 0, 0];
    for (let at = 0; at < colors.length; at += 4) {
      const [red = 0, green = 0, blue = 0] = colors.subarray(at, at + 3);
      if (red > 90 || green > 90 || blue < 160) continue;
      const [x, y] = [(at / 4) % width, Math.floor(at / 4 / width)];
      [left, top] = [Math.min(left, x), Math.min(top, y)];
      [right, bottom] = [Math.max(right, x + 1), Math.max(bottom, y + 1)];
    }
    const blue = { x: left, y: top, width: right - left, height: bottom - top };
    return { all: { x: 0, y: 0, width, height }, blue };
  }, image.data);
}

/** Each side is where it should be, or one pixel off where it falls between two. */
function expectClose(actual: Box, expected: Box): void {
  const sides = ({ x, y, width, height }: Box) => [x, y, x + width, y + height];
  const [is, shouldBe] = [sides(actual), sides(expected)];
  const off = is.map((side, at) => Math.abs(side - (shouldBe[at] as number)));
  expect(Math.max(...off), `[${is}] instead of [${shouldBe}]`).toBeLessThanOrEqual(1);
}

/** A window of ours for each test, in a browser on a screen with `scale` pixels per CSS pixel. */
function useWindow(scale: number, env: Partial<McpEnv> = {}) {
  let person: PersonsBrowser;
  let settings: PersonsTab;
  let server: TestServer;

  beforeAll(async () => {
    person = await openPersonsBrowser(chromium.executablePath(), [
      '--window-size=800,600',
      `--force-device-scale-factor=${scale}`,
    ]);
    settings = await person.openTab('chrome://settings/appearance');
  });
  afterAll(() => person?.quit());
  beforeEach(async () => {
    server = await connect({
      browser: { mode: 'cdp', cdpUrl: person.cdpUrl },
      viewport: null,
      actionTimeoutMs: 20_000,
      ...env,
    });
  });
  afterEach(() => server.close());

  const ourPage = async () =>
    (await server.sessions.run(undefined, async ({ page }) => page)).value;
  const inPage = async <T>(script: string) => (await ourPage()).evaluate<T>(script);
  const call: TestServer['call'] = (name, args) => server.call(name, args);

  return {
    call,
    ourPage,
    inPage,
    person: () => person,
    zoom: (factor: number) =>
      settings.evaluate(
        `new Promise((done) => chrome.settingsPrivate.setDefaultZoom(${factor}, done))`,
      ),
    async open(path: keyof typeof PAGES) {
      const { text, isError } = await call('human_goto', { url: `${site.url}${path}` });
      expect(isError, text).toBe(false);
    },
    shoot: async (args = {}) => look(await ourPage(), await call('human_screenshot', args)),
    /** Where the mark is, as the coordinates of the tools count. */
    markInWindow: () =>
      inPage<Box>(`(({ x, y, width, height }) => ({ x, y, width, height }))(
        document.querySelector('#mark').getBoundingClientRect())`),
    windowSize: () => inPage<Box>('({ x: 0, y: 0, width: innerWidth, height: innerHeight })'),
    /** Clicks on the middle of `box`. Returns the ids of what was hit. */
    async clickOn({ x, y, width, height }: Box) {
      await call('human_click', { x: x + width / 2, y: y + height / 2 });
      return inPage<string[]>('hits.splice(0)');
    },
  };
}

describe.each([1, 2])('on a screen with %d pixels per CSS pixel', (scale) => {
  const window = useWindow(scale);
  const { open, shoot, inPage, markInWindow, windowSize } = window;

  describe.each([1, 1.25, 0.8])('at a zoom of %d', (factor) => {
    beforeEach(() => window.zoom(factor));

    it.each(['png', 'jpeg'])('shows things where a click finds them, as %s', async (format) => {
      await open('/');
      await inPage('scrollTo(0, 750)');
      const { all, blue } = await shoot({ format });
      expectClose(all, await windowSize());
      expectClose(blue, await markInWindow());
      expect(await window.clickOn(blue)).toEqual(['mark']);
      expect(await inPage('widths')).toEqual([]);
    });

    it('shows the whole page, and leaves it where it was', async () => {
      await open('/');
      await inPage('scrollTo(0, 750)');
      const [from, size] = [await inPage('scrollY'), await windowSize()];
      const { all, blue } = await shoot({ fullPage: true });
      expectClose(all, { x: 0, y: 0, width: size.width, height: 2000 });
      expectClose(blue, MARK);
      expect(await inPage('scrollY')).toBe(from);
      expect(await windowSize()).toEqual(size);
    });

    it('shows an element, and nothing else', async () => {
      await open('/');
      const { all, blue } = await shoot({ selector: '#mark' });
      expectClose(all, ONLY_THE_MARK);
      expectClose(blue, ONLY_THE_MARK);
    });

    it('shows all of an element that is taller than the window', async () => {
      await open('/tall');
      const { blue } = await shoot({ selector: '#mark' });
      expectClose(blue, { x: 0, y: 0, width: 300, height: 1500 });
    });

    it.each(['/wide', '/right-to-left'] as const)('knows where %s is scrolled to', async (path) => {
      await open(path);
      expectClose((await shoot({ selector: '#mark' })).blue, ONLY_THE_MARK);
      const { blue } = await shoot();
      expectClose(blue, await markInWindow());
      expect(await window.clickOn(blue)).toEqual(['mark']);
    });
  });
});

describe('in a zoomed browser, on a screen with two pixels per CSS pixel', () => {
  const window = useWindow(2);
  const { call, open, shoot, inPage, markInWindow } = window;
  beforeEach(() => window.zoom(1.25));

  it('shows what a click finds, after somebody zoomed in with two fingers', async () => {
    await open('/');
    await inPage('scrollTo(0, 800)');
    const page = await window.ourPage();
    const fingers = await page.context().newCDPSession(page);
    await fingers.send('Input.synthesizePinchGesture', { x: 200, y: 100, scaleFactor: 2 });
    expect(await inPage('visualViewport.scale')).toBeGreaterThan(1.5);
    expect(await window.clickOn((await shoot()).blue)).toEqual(['mark']);
  });

  it('waits for a page that is scrolling by itself', async () => {
    await open('/');
    await inPage(`void (function step(now, start = now) {
      const done = Math.min((now - start) / 400, 1);
      scrollTo(0, 400 + 400 * done);
      if (done < 1) requestAnimationFrame((later) => step(later, start));
    })(performance.now())`);
    const { blue } = await shoot();
    expect(await inPage('scrollY')).toBe(800);
    expectClose(blue, await markInWindow());
  });

  describe('with forced colors emulated', () => {
    // The mark is not blue then, so an image that has blue in it is a wrong one.
    beforeEach(async () => {
      await open('/');
      await call('human_emulate_media', { forcedColors: 'active' });
      await inPage('scrollTo(0, 750)');
    });

    it('shows the window in them', async () => {
      expect((await shoot()).blue.width).toBeLessThan(0);
    });

    it('shows more than the window in them, or from Chromium 159 on says that it cannot', async () => {
      const page = await window.ourPage();
      const version = Number.parseInt(page.context().browser()?.version() ?? '', 10);
      const image = await call('human_screenshot', { fullPage: true });
      expect(image.isError).toBe(version >= 159);
      if (image.isError) expect(image.text).toContain('drops the emulated forced colors');
      else expect((await look(page, image)).blue.width).toBeLessThan(0);
      expect((await shoot()).blue.width).toBeLessThan(0);
    });
  });

  /** Text cannot be drawn for `ms`, and a picture waits for it. */
  const holdFontBack = async (ms: number) => {
    await (await window.ourPage()).route('**/late-font', async (route) => {
      await sleep(ms);
      await route.abort().catch(() => undefined);
    });
    await inPage(`void (() => {
      const font = new FontFace('late', 'url(/late-font)');
      document.fonts.add(font);
      font.load().catch(() => {});
    })()`);
  };

  it('waits for the fonts of the page', async () => {
    await open('/');
    await holdFontBack(300);
    await inPage(`void document.fonts.ready.then(() => {
      document.querySelector('#mark').style.width = '250px';
    })`);
    const { blue } = await shoot({ fullPage: true });
    expectClose(blue, { ...MARK, width: 250 });
  });

  /** Lets `step` do something at a command that a picture takes, before it goes on. */
  const atEachCommand = async (step: (method: string, done: Promise<unknown>) => unknown) => {
    const context = (await window.ourPage()).context();
    const connectTo = context.newCDPSession.bind(context);
    vi.spyOn(context, 'newCDPSession').mockImplementation(async (page) => {
      const browser = await connectTo(page);
      const send = browser.send.bind(browser) as (...args: unknown[]) => Promise<unknown>;
      const sendAndStep = async (method: string, ...args: unknown[]) => {
        const answer = send(method, ...args);
        await Promise.all([answer, step(method, answer)]);
        return answer;
      };
      return Object.assign(browser, { send: sendAndStep });
    });
  };

  // The browser has other words for the end of the second kind.
  it.each(['/tall', 'javascript:next'])('shows %s when it comes before the fonts', async (url) => {
    await open('/');
    await inPage(`next = ${JSON.stringify(PAGES['/tall'])}`);
    await holdFontBack(3000);
    const page = await window.ourPage();
    let hasLeft = false;
    await atEachCommand((method) => {
      if (method !== 'Runtime.evaluate' || hasLeft) return;
      hasLeft = true;
      return page.evaluate(`void setTimeout(() => { location.href = '${url}' }, 50)`);
    });
    const { blue } = await shoot({ selector: '#mark' });
    expect(hasLeft).toBe(true);
    expectClose(blue, { x: 0, y: 0, width: 300, height: 1500 });
  });

  it.each<[string, (page: Page) => Promise<unknown>]>([
    ['was removed', (page) => page.evaluate(`document.querySelector('#mark').remove()`)],
    ['was hidden', (page) => page.evaluate(`document.querySelector('#mark').hidden = true`)],
    ['is not in the page that came next', (page) => page.goto(`${site.url}/nothing`)],
  ])('has no picture of an element that %s meanwhile', async (_, leave) => {
    await open('/');
    const page = await window.ourPage();
    await atEachCommand(async (method, done) => {
      if (method !== 'Page.captureScreenshot') return;
      await done;
      await leave(page);
    });
    const { text, isError } = await call('human_screenshot', { selector: '#mark' });
    expect(isError, text).toBe(true);
    expect(text).toMatch(/waiting for locator\('#mark'\)|no longer visible/);
  });

  it('is not misled by a page with an innerWidth of its own', async () => {
    await open('/');
    const size = await window.windowSize();
    await inPage('innerWidth = 320; innerHeight = 200');
    expectClose((await shoot()).all, size);
  });

  it('does not wait for a page to stop growing', async () => {
    await open('/');
    await inPage(`void setInterval(() => {
      const filler = document.querySelector('div');
      filler.style.height = filler.offsetHeight + 1 + 'px';
    }, 5)`);
    const attempts = vi.spyOn((await window.ourPage()).context(), 'newCDPSession');
    expectClose((await shoot({ fullPage: true })).blue, MARK);
    // One, and another because the first took the scrollbar away.
    expect(attempts.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('shows the next page when it is overtaken by it', async () => {
    for (let round = 0; round < 10; round++) {
      await open('/');
      await inPage(`setTimeout(() => { location.search = '${round}' }, ${round})`);
      const { text, isError } = await call('human_screenshot');
      expect(isError, text).toBe(false);
    }
  });

  it('takes no video at the same time, and says so', async () => {
    await open('/');
    await call('human_start_recording', { quality: 'fast' });
    const refused = await call('human_screenshot');
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toContain('Stop the recording first');
    await call('human_stop_recording', { filenames: ['with-video.json'] });

    await call('human_start_recording', { video: false });
    expectClose((await shoot({ selector: '#mark' })).blue, ONLY_THE_MARK);
  });
});

describe('while a video is being recorded, on a screen with two pixels per CSS pixel', () => {
  const { call, open, shoot, inPage, markInWindow, windowSize } = useWindow(2);

  it('shows things where a click finds them', async () => {
    await open('/');
    await inPage('scrollTo(0, 750)');
    await call('human_start_recording', { quality: 'fast' });
    for (let round = 0; round < 4; round++) {
      const { all, blue } = await shoot();
      expectClose(all, await windowSize());
      expectClose(blue, await markInWindow());
      expectClose((await shoot({ fullPage: true })).blue, MARK);
      expectClose((await shoot({ selector: '#mark' })).blue, ONLY_THE_MARK);
    }
    expect((await call('human_stop_recording', { filenames: ['video.json'] })).isError).toBe(false);
  });

  it('does not take the right part of a page for the left one', async () => {
    await open('/right-to-left');
    const wholePage = await shoot({ fullPage: true });
    await call('human_start_recording', { quality: 'fast' });
    expect((await call('human_screenshot')).text).toContain('Stop the recording first');
    const { all, blue } = await shoot({ fullPage: true });
    expectClose(all, wholePage.all);
    expectClose(blue, wholePage.blue);
  });
});

describe('when there is nothing to show in time', () => {
  const window = useWindow(1, { actionTimeoutMs: 1000 });
  const { call, open, windowSize } = window;
  beforeEach(() => window.zoom(1.25));

  it.each([
    ['#missing', /Timeout.*waiting for locator\('#missing'\)/s],
    ['#hidden', /Timeout.*hidden <div id="hidden"/s],
    ['div', /strict mode violation/],
  ])('says why there is no picture of %s', async (selector, why) => {
    await open('/');
    const { text, isError } = await call('human_screenshot', { selector });
    expect(isError).toBe(true);
    expect(text).toMatch(why);
  });

  it('gives up on a browser that hangs, and goes on when it is back', async () => {
    await open('/');
    const size = await windowSize();
    window.person().hang();
    try {
      const { text, isError } = await call('human_screenshot');
      expect(isError).toBe(true);
      expect(text).toContain('the browser did not finish one in time');
    } finally {
      window.person().recover();
    }
    await expect.poll(async () => (await call('human_screenshot')).isError).toBe(false);
    expect(await windowSize()).toEqual(size);
  });
});

describe('something that never holds still', () => {
  const LIMIT = 2000;
  const slow = useWindow(1, { actionTimeoutMs: LIMIT });
  // Less than the pauses between five tries take together.
  const quick = useWindow(1, { actionTimeoutMs: 600 });

  const openWithMovingMark = async ({ open, inPage }: typeof slow) => {
    await open('/');
    await inPage(`void setInterval(() => {
      const mark = document.querySelector('#mark');
      mark.style.left = (mark.offsetLeft + 1) % 400 + 'px';
    }, 25)`);
  };

  it('is shown when there is no time for another try', async () => {
    await openWithMovingMark(quick);
    const shoot = () => quick.call('human_screenshot', { selector: '#mark' });
    // Again if this machine is so busy that there is no time for the first.
    await expect.poll(async () => (await shoot()).isError).toBe(false);
  });

  it('is shown when the browser hangs at another try', async () => {
    await openWithMovingMark(slow);
    const attempts = vi.spyOn((await slow.ourPage()).context(), 'newCDPSession');
    const answer = slow.call('human_screenshot', { selector: '#mark' });
    await vi.waitUntil(() => attempts.mock.calls.length > 1, { timeout: LIMIT, interval: 5 });
    slow.person().hang();
    await sleep(LIMIT + 200);
    slow.person().recover();
    // It moves while the picture is taken, so where it is in there is not certain.
    expect((await look(await slow.ourPage(), await answer)).blue.width).toBeGreaterThan(0);
  });
});

describe('without a time limit', () => {
  const { open, shoot, markInWindow } = useWindow(1, { actionTimeoutMs: 0 });

  it('shows the same', async () => {
    await open('/');
    expectClose((await shoot({ fullPage: true })).blue, MARK);
    expectClose((await shoot({ selector: '#mark' })).blue, ONLY_THE_MARK);
    expectClose((await shoot()).blue, await markInWindow());
  });
});

// Two pictures at a time, and the page is left with the size of one of them.
describe('a picture that nobody waits for any more', () => {
  const { call, open, windowSize } = useWindow(2, { actionTimeoutMs: 30 });

  it.each([
    ['the next one', 15, () => call('human_screenshot')],
    [
      'a video',
      8,
      async () => {
        await call('human_start_recording', { quality: 'fast' });
        await call('human_stop_recording', { filenames: ['a.json'], overwrite: true });
      },
    ],
  ])('is out of the way before %s', async (_, rounds, takeAnother) => {
    await open('/');
    const size = await windowSize();
    let givenUp = 0;
    for (let round = 0; round < rounds; round++) {
      if ((await call('human_screenshot', { fullPage: true })).isError) givenUp++;
      await takeAnother();
    }
    expect(givenUp).toBeGreaterThan(0);
    await expect.poll(windowSize).toEqual(size);
  });
});

it('is what Playwright takes, where the page has a size of its own', async () => {
  const { call, sessions, close } = await connect();
  try {
    await call('human_goto', { url: site.url });
    const { value: page } = await sessions.run(undefined, async (session) => session.page);
    // The first of the whole page differs from all that follow, also without us.
    await page.screenshot({ fullPage: true });
    const askBrowser = vi.spyOn(page.context(), 'newCDPSession');
    for (const [args, expected] of [
      [{}, () => page.screenshot()],
      // What an agent may send for an argument that it does not need.
      [{ selector: '' }, () => page.screenshot()],
      [{ format: 'jpeg' }, () => page.screenshot({ type: 'jpeg', quality: 80 })],
      [{ fullPage: true }, () => page.screenshot({ fullPage: true })],
      [{ selector: '#mark' }, () => page.locator('#mark').screenshot()],
    ] as const) {
      const { content } = await call('human_screenshot', args);
      expect(content[0]).toMatchObject({ data: (await expected()).toString('base64') });
    }
    expect(askBrowser).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});
