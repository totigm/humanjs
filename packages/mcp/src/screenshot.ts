/**
 * The picture that `human_screenshot` returns.
 *
 * An agent looks at it and clicks by coordinates, which are CSS pixels from
 * the top left of the window. So one pixel of the picture has to be one CSS
 * pixel. In a browser that we launch it is: the page has a viewport of its
 * own, with one pixel per CSS pixel. In a window of the user's browser,
 * Playwright's screenshots have the pixels of the screen, and in one that is
 * zoomed they show another part of the page. There the browser is asked for
 * the picture directly.
 */

import { sleep } from '@humanjs/playwright';
import type { CDPSession, Frame, JSHandle, Locator, Page } from 'playwright';
import { windowForPicture } from './page-functions';
import type { Session } from './session';

export interface ScreenshotRequest {
  /** Show this element instead of the page. */
  readonly selector?: string;
  /** Show all of the page and not only what is in the window. */
  readonly fullPage?: boolean;
  readonly type: 'png' | 'jpeg';
  /** From 0 to 100, for a JPEG. */
  readonly quality?: number;
}

/** Takes a screenshot, in `timeoutMs` at most, or however long it takes if that is 0. */
export async function takeScreenshot(
  { human, page, recording }: Pick<Session, 'human' | 'page' | 'recording'>,
  { selector, fullPage = false, ...image }: ScreenshotRequest,
  timeoutMs: number,
): Promise<Buffer> {
  const element = selector ? page.locator(selector) : null;
  const byPlaywright = (options: { readonly scale?: 'css'; readonly timeout?: number } = {}) =>
    element
      ? element.screenshot({ ...image, ...options })
      : human.screenshot({ fullPage, ...image, ...options });
  if (page.viewportSize()) return byPlaywright();

  const startedAt = Date.now();
  const timeLeft = () => timeoutMs && Math.max(1, timeoutMs - (Date.now() - startedAt));
  const subject = element ?? (fullPage ? 'page' : 'window');
  if (recording?.video) {
    // Its pictures take turns with Playwright's, and would not with ours.
    if (!(await inTurn(page, timeLeft(), () => isShownRightByPlaywright(subject, page)))) {
      throw new Error(
        'No screenshot: while a video is being recorded, there is no way to take a right one in a browser that is zoomed, or of a part of a right-to-left page that is wider than its window. Stop the recording first, or ask the user to set the zoom to 100%, where fullPage works for any page. human_outline and human_page_text work meanwhile.',
      );
    }
    return byPlaywright({ scale: 'css', timeout: timeLeft() });
  }
  if (element) {
    // These say what they waited for in vain, and what they found instead.
    await element.waitFor({ state: 'visible', timeout: timeLeft() });
    await element.scrollIntoViewIfNeeded({ timeout: timeLeft() });
  }
  const hasTimeFor = (ms: number) => timeoutMs === 0 || ms < timeLeft();
  const taken: Taken = {};
  return inTurn(
    page,
    timeLeft(),
    (signal) => pictureOf(subject, page, image, { signal, hasTimeFor, taken }),
    () => taken.last,
  );
}

/**
 * What the browser is doing for a picture of each page, also when nobody waits
 * for it any more. None rejects.
 *
 * To take a picture, Chromium gives the page the size of it, and then the size
 * it found. With two at a time, or if we leave in the middle of one, the page
 * is left with the size of a picture, in the window of the user.
 */
const working = new WeakMap<Page, Promise<unknown>>();

/**
 * Runs `work` once the browser is done with what it was asked before. If that
 * takes longer than `ms`, this ends with what there is so far, or fails if that
 * is nothing. The signal then tells `work` to ask for nothing more. An `ms` of 0
 * is no limit.
 */
async function inTurn<T>(
  page: Page,
  ms: number,
  work: (signal: AbortSignal) => Promise<T>,
  soFar: () => T | undefined = () => undefined,
): Promise<T> {
  const givenUp = new AbortController();
  const before = working.get(page);
  const result = (async () => {
    await before;
    givenUp.signal.throwIfAborted();
    return work(givenUp.signal);
  })();
  working.set(
    page,
    result.catch(() => undefined),
  );
  if (ms === 0) return result;

  const timer = setTimeout(() => {
    givenUp.abort(
      new Error(
        'No screenshot: the browser did not finish one in time. Either the page takes long to draw, or the browser hangs.',
      ),
    );
  }, ms);
  const tooLong = new Promise<T>((resolve, reject) => {
    givenUp.signal.addEventListener('abort', () => {
      const last = soFar();
      if (last === undefined) reject(givenUp.signal.reason);
      else resolve(last);
    });
  });
  try {
    return await Promise.race([result, tooLong]);
  } finally {
    clearTimeout(timer);
  }
}

/** Longest that a recording waits for a browser that may be hanging. */
const MAX_WAIT_MS = 10_000;

/**
 * Resolves when no picture of `page` is being taken: one that took too long for
 * a screenshot still is. For whoever takes pictures without asking for a turn.
 */
export async function untilNoPicture(page: Page): Promise<void> {
  await inTurn(page, MAX_WAIT_MS, async () => undefined).catch(() => undefined);
}

/** What to show: what is in the window, the whole page, or an element of it. */
type Subject = 'window' | 'page' | Locator;

/** A part of the page, in CSS pixels from its top left corner. */
interface Area {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** What a picture has to show, and how to ask for it. */
interface Shot {
  readonly area: Area;
  /** Whether part of it is outside of the window. */
  readonly isBeyondWindow: boolean;
  /** Pixels of the screen per CSS pixel. */
  readonly pixelRatio: number;
  /** How much of that is the zoom of the browser. The rest is the screen. */
  readonly zoom: number;
}

/**
 * How often to try for a picture of something that does not hold still. The
 * second is good when the first one itself moved it: a picture of more than the
 * window takes the scrollbar away, and any ends a zoom made with two fingers. The
 * others are for a page that is scrolling by itself.
 */
const MAX_ATTEMPTS = 5;

/**
 * The last picture, for when there is no time for a better one. What it shows
 * may have moved since, or it was too late to find out.
 */
interface Taken {
  last?: Buffer;
}

/** An element that was there a moment ago takes no longer than this to find. */
const FIND_AGAIN_MS = 1000;

/** Takes a picture that shows `subject` where it is once it has been taken. */
async function pictureOf(
  subject: Subject,
  page: Page,
  image: Pick<ScreenshotRequest, 'type' | 'quality'>,
  {
    signal,
    hasTimeFor,
    taken,
  }: {
    readonly signal: AbortSignal;
    readonly hasTimeFor: (ms: number) => boolean;
    readonly taken: Taken;
  },
): Promise<Buffer> {
  for (let attempt = 1; ; attempt++) {
    const startedAt = Date.now();
    let shown: PageDocument | undefined;
    try {
      const current = await page.evaluateHandle(() => document);
      shown = current;
      const { picture, hasMoved } = await withBrowser(page, async (browser) => {
        const shot = await aimAt(subject, browser);
        signal.throwIfAborted();
        const picture = await capture(shot, page, current, image, browser);
        taken.last = picture;
        const { area } = await aimAt(subject, browser);
        return { picture, hasMoved: hasMovedFrom(shot.area, area, subject) };
      });
      // With time to spare: a heavy page is busy with a picture also after it was
      // given up on, and does not get to what it is asked next.
      const hasTime = hasTimeFor(2 * (Date.now() - startedAt));
      if (!hasMoved || !hasTime || attempt === MAX_ATTEMPTS) return picture;
    } catch (error) {
      if (attempt === MAX_ATTEMPTS || page.isClosed() || !(await isGone(shown))) throw error;
      // The page navigated meanwhile, and Playwright waits for the next document.
      // Or its tab crashed, and then the attempts that are left fail as well.
      taken.last = undefined;
    } finally {
      shown?.dispose().catch(() => undefined);
    }
    await sleep(100 * (attempt - 1));
  }
}

type PageDocument = JSHandle<Document>;

/** Whether the page has another document by now, or none: it had none to give, or it crashed. */
async function isGone(shown: PageDocument | undefined): Promise<boolean> {
  if (!shown) return true;
  return shown.evaluate(() => false).catch(() => true);
}

/** After a navigation, the browser takes no longer than this to finish a picture. */
const OVERTAKEN_MS = 1000;

/**
 * Asks the browser for a picture. When a navigation overtakes it at the wrong
 * moment, the answer never comes. This fails then, so that whoever called
 * leaves: until then the window shows the new page as the picture was to be.
 */
async function capture(
  { area, zoom, pixelRatio, isBeyondWindow }: Shot,
  page: Page,
  shown: PageDocument,
  { type, quality }: Pick<ScreenshotRequest, 'type' | 'quality'>,
  browser: CDPSession,
): Promise<Buffer> {
  let timer: NodeJS.Timeout | undefined;
  let stop = (_: Error): void => undefined;
  const overtaken = new Promise<never>((_, reject) => {
    stop = reject;
  });
  // Also said of a page that only changes its address, and is still there.
  const onNavigated = (frame: Frame): void => {
    if (frame !== page.mainFrame()) return;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (await isGone(shown)) stop(new Error('No screenshot: the page navigated away.'));
    }, OVERTAKEN_MS);
  };
  page.on('framenavigated', onNavigated);
  try {
    const answer = browser.send('Page.captureScreenshot', {
      format: type,
      quality,
      // Counted as if the browser were not zoomed. The scale brings it from the
      // pixels of the screen to one per CSS pixel.
      clip: {
        x: area.x * zoom,
        y: area.y * zoom,
        width: area.width * zoom,
        height: area.height * zoom,
        scale: 1 / pixelRatio,
      },
      captureBeyondViewport: isBeyondWindow,
    });
    const { data } = await Promise.race([answer, overtaken]);
    return Buffer.from(data, 'base64');
  } finally {
    page.off('framenavigated', onNavigated);
    clearTimeout(timer);
  }
}

/** Finds out where in the page `subject` is now. */
async function aimAt(subject: Subject, browser: CDPSession): Promise<Shot> {
  const inner = await windowOf(browser);
  const box =
    typeof subject === 'string' ? null : await subject.boundingBox({ timeout: FIND_AGAIN_MS });
  const metrics = await metricsOf(browser);
  const { cssContentSize, pixelRatio, zoom, scrolledTo } = metrics;

  // As if nobody had zoomed in with two fingers: a picture puts an end to that.
  const inWindow: Area = { ...scrolledTo, ...inner };
  let area = inWindow;
  if (subject === 'page') {
    area = { x: 0, y: 0, width: cssContentSize.width, height: cssContentSize.height };
  } else if (subject !== 'window') {
    if (!box) throw new Error('No screenshot: the element is no longer visible.');
    area = wholePixels({ ...box, x: inWindow.x + box.x, y: inWindow.y + box.y });
  }
  return { area, isBeyondWindow: !contains(inWindow, area), pixelRatio, zoom };
}

/**
 * The size of the window with its scrollbars, which the metrics leave out. Asked
 * where the scripts of the page have no reach: they can have an `innerWidth` of
 * their own.
 */
async function windowOf(browser: CDPSession): Promise<{ width: number; height: number }> {
  const { frameTree } = await browser.send('Page.getFrameTree');
  const { executionContextId } = await browser.send('Page.createIsolatedWorld', {
    frameId: frameTree.frame.id,
    worldName: 'humanjs',
  });
  const { result } = await browser.send('Runtime.evaluate', {
    expression: `(${windowForPicture})()`,
    contextId: executionContextId,
    awaitPromise: true,
    returnByValue: true,
  });
  return result.value;
}

async function metricsOf(browser: CDPSession) {
  const metrics = await browser.send('Page.getLayoutMetrics');
  const { cssVisualViewport, visualViewport, layoutViewport } = metrics;
  const pixelRatio = visualViewport.clientWidth / cssVisualViewport.clientWidth;
  return {
    ...metrics,
    pixelRatio,
    zoom: cssVisualViewport.zoom ?? 1,
    // From the numbers in pixels of the screen: the ones in CSS pixels are
    // rounded. They count from the left end of the page, as a picture does,
    // also in one that is written from right to left and starts at the right.
    scrolledTo: { x: layoutViewport.pageX / pixelRatio, y: layoutViewport.pageY / pixelRatio },
  };
}

/**
 * Whether Playwright's screenshots show the right part of the page. They do not
 * in a browser that is zoomed, nor where a page counts from its right end, unless
 * they show all of it.
 */
function isShownRightByPlaywright(subject: Subject, page: Page): Promise<boolean> {
  return withBrowser(page, async (browser) => {
    const { cssVisualViewport, zoom, scrolledTo } = await metricsOf(browser);
    const isFromTheLeft = Math.abs(cssVisualViewport.pageX - scrolledTo.x) < 1;
    return zoom === 1 && (subject === 'page' || isFromTheLeft);
  });
}

async function withBrowser<T>(page: Page, use: (browser: CDPSession) => Promise<T>): Promise<T> {
  const browser = await page.context().newCDPSession(page);
  try {
    return await use(browser);
  } finally {
    // Not waited for: a page that is being closed does not answer this.
    browser.detach().catch(() => undefined);
  }
}

function wholePixels({ x, y, width, height }: Area): Area {
  const [left, top] = [Math.floor(x), Math.floor(y)];
  return {
    x: left,
    y: top,
    width: Math.ceil(x + width) - left,
    height: Math.ceil(y + height) - top,
  };
}

/** Give or take the pixel that rounding can add. */
function contains(outer: Area, inner: Area): boolean {
  return (
    inner.x > outer.x - 1 &&
    inner.y > outer.y - 1 &&
    inner.x + inner.width < outer.x + outer.width + 1 &&
    inner.y + inner.height < outer.y + outer.height + 1
  );
}

/** A whole page that got longer, as one that loads more does, is where it was. */
function hasMovedFrom(before: Area, now: Area, subject: Subject): boolean {
  return (
    now.x !== before.x ||
    now.y !== before.y ||
    now.width !== before.width ||
    (now.height !== before.height && subject !== 'page')
  );
}
