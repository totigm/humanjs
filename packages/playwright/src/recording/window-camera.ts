/// <reference lib="dom" />

import { sleep } from '@humanjs/core';
import type { CDPSession, Page } from 'playwright';
import { imageSize } from './image-size';

/** What a picture is asked for with. */
export interface PictureOptions {
  readonly type: 'jpeg' | 'png';
  /** JPEG quality (0-100). */
  readonly quality?: number;
  /** How long it may take, in ms. */
  readonly timeout: number;
}

/**
 * Takes pictures of a page that is as big as its window: `viewport: null`, or
 * a browser that was attached to.
 *
 * `page.screenshot()` cuts the picture out by the size of the page in CSS
 * pixels. In a browser that is zoomed those are not the pixels of the window:
 * zoomed in, the picture lacks the right and the bottom of the page, and zoomed
 * out, it has a blank margin there. This asks Chromium for what the window
 * shows, whole. No place to cut it out at is involved either, so the picture is
 * right while the page scrolls.
 *
 * It shows what a person would see: the text caret blinks, and text is there
 * before its font is, where `page.screenshot()` hides the one and waits for
 * the other.
 */
export interface WindowCamera {
  /**
   * Whether the next picture is to be taken with this. Not of a page that was
   * given a size of its own, which can happen at any time, and not in a browser
   * that cannot do it: only Chromium can.
   */
  isUsable(): boolean;
  /**
   * Takes a picture, or rejects: with a `TimeoutError` when it takes longer
   * than it may. One that never comes back does not hold up the next.
   *
   * `null` while the flow takes screenshots of its own and there are only those
   * to be had. Nothing is wrong then, and the next try may well have one.
   */
  take(options: PictureOptions): Promise<Buffer | null>;
  /** Lets go of the browser. Does not wait for it. */
  close(): void;
}

/** How often to try for one picture, and how long to leave the page in between. */
const MAX_ATTEMPTS = 3;
const FRAME_MS = 16;

/**
 * How long a screenshot that waits for those of the flow may take. Usually it
 * is done long before. But one that a navigation overtakes is never answered,
 * and the next one of the flow stands behind it all that time. After a
 * screenshot, a flow often goes on to another page.
 */
const QUEUED_WAIT_MS = 1000;

export function createWindowCamera(page: Page): WindowCamera {
  let canCapture = true;
  let opening: Promise<CDPSession> | null = null;
  // The last picture of the window. The next is nearly always of the same size.
  // Until there is one, nothing says that they can be told from others.
  let latest: Buffer | null = null;
  // How often the page was laid out at another size.
  let resizes = 0;
  // How often there was only a picture of something else to be had.
  let others = 0;
  // The screenshot that is waiting for those of the flow, or being taken.
  let queued: Promise<Buffer> | null = null;

  const open = async (): Promise<CDPSession> => {
    const session = await page.context().newCDPSession(page);
    session.on('Page.frameResized', () => {
      resizes += 1;
    });
    // Not waited for: what is sent next comes after it anyway.
    session.send('Page.enable').catch(() => undefined);
    return session;
  };

  const close = (): void => {
    opening?.then((session) => session.detach()).catch(() => undefined);
    opening = null;
  };

  /**
   * Whether this is a picture of the window. While the flow takes a screenshot
   * of the whole page, or of one element, the browser hands out that.
   *
   * The size tells, but for a picture that was on its way when such a
   * screenshot began. That one can be as big as the window and show another
   * part of the page. For a screenshot of the whole page Chromium lays the page
   * out at its full size and back again, so the picture was `resizedMeanwhile`.
   * When a person resizes the window it was too, and then its size is a new one.
   *
   * For a screenshot of a part that is in view, an element or a `clip`, the page
   * is not laid out anew, and nothing tells. Fewer than one in a hundred of
   * those leave a frame that is off.
   */
  const isOfWindow = async (
    picture: Buffer,
    deadline: number,
    resizedMeanwhile = false,
  ): Promise<boolean> => {
    const size = imageSize(picture);
    if (!size) return false;
    const usual = latest && imageSize(latest);
    if (size.width === usual?.width && size.height === usual.height) return !resizedMeanwhile;
    const shown = await before(
      deadline,
      page.evaluate(() => ({
        width: window.innerWidth,
        height: window.innerHeight,
        ratio: window.devicePixelRatio,
      })),
    );
    // The page knows its size in whole CSS pixels, so it can be one of them off.
    const isClose = (pixels: number, cssPixels: number) =>
      Math.abs(pixels - cssPixels * shown.ratio) < shown.ratio + 1;
    return isClose(size.width, shown.width) && isClose(size.height, shown.height);
  };

  const capture = async ({ type, quality }: PictureOptions, deadline: number): Promise<Buffer> => {
    opening ??= open();
    const session = await before(deadline, opening);
    const { data } = await before(
      deadline,
      session.send('Page.captureScreenshot', { format: type, quality }),
    );
    return Buffer.from(data, 'base64');
  };

  /**
   * A screenshot that comes after those of the flow, because Playwright takes
   * one at a time. Whoever waits for it can stop doing so, but it is not cut
   * short. Playwright would go on to the next one while Chromium still has the
   * page laid out for this one, and a zoomed window would be left at the wrong
   * size by the two of them, for good.
   */
  const queue = ({ type, quality }: PictureOptions): Promise<Buffer> => {
    queued ??= page.screenshot({ type, quality, timeout: QUEUED_WAIT_MS }).finally(() => {
      queued = null;
    });
    return queued;
  };

  /** One try. `null` when all there was to have is pictures of something else. */
  const attempt = async (
    options: PictureOptions,
    deadline: number,
    isLast: boolean,
  ): Promise<Buffer | null> => {
    const resizesBefore = resizes;
    const picture = await capture(options, deadline);
    if (await isOfWindow(picture, deadline, resizes !== resizesBefore)) {
      latest = picture;
      return picture;
    }
    others += 1;
    // To come after the flow's is what this one is for: it is off when the page
    // scrolls. Only when there is no more time to try is it better than nothing,
    // if the browser is not zoomed and it is of the window too.
    const own = await before(deadline, queue(options));
    if (!isLast) return null;
    if (await isOfWindow(own, deadline)) return own;
    if (latest !== null) return null;
    // Nothing has ever been the size that the page says its window is.
    canCapture = false;
    return own;
  };

  return {
    isUsable: () => canCapture && page.viewportSize() === null,
    async take(options) {
      const deadline = Date.now() + options.timeout;
      const seenBefore = others + resizes;
      for (let left = MAX_ATTEMPTS - 1; ; left--) {
        try {
          const picture = await attempt(options, deadline, left === 0);
          if (picture || left === 0) return picture;
        } catch (error) {
          // A session whose capture was overtaken by a navigation may not
          // answer again. The next picture gets a new one.
          close();
          if (/only available in Chromium/.test(String(error))) {
            canCapture = false;
            return page.screenshot(options);
          }
          const isLate = error instanceof Error && error.name === 'TimeoutError';
          // Screenshots take their time, and this one was waiting for them.
          const hadToWait = queued !== null || others + resizes > seenBefore;
          if (isLate && latest && hadToWait) return null;
          if (isLate || left === 0 || page.isClosed()) throw error;
          // A document that has only just arrived has nothing to show yet.
          await sleep(FRAME_MS);
        }
      }
    },
    close,
  };
}

/** `promise`, or a `TimeoutError` if it has not settled by `deadline`. */
async function before<T>(deadline: number, promise: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error('Timed out waiting for a picture of the window');
      error.name = 'TimeoutError';
      reject(error);
    }, deadline - Date.now());
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}
