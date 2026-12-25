import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { createWindowCamera } from './window-camera';

/** A PNG as far as its header goes, which is where its size is. */
function png(width: number, height: number): Buffer {
  const picture = Buffer.alloc(24);
  picture.writeUInt32BE(0x89504e47, 0);
  picture.writeUInt32BE(width, 16);
  picture.writeUInt32BE(height, 20);
  return picture;
}

const WINDOW = png(800, 457);
const WHOLE_PAGE = png(800, 4000);
/** What Playwright makes of the window at a zoom of 125%. */
const CUT = png(640, 366);

const never = (): Promise<Buffer> => new Promise(() => {});
const unpainted = (): Promise<Buffer> => Promise.reject(new Error('Unable to capture screenshot'));

/** A page in a window of 800x457 pixels, zoomed to 125%. */
function makePage(script: {
  /** What the browser answers, call by call. The last one is for all that follow. */
  readonly direct: ReadonlyArray<() => Promise<Buffer>>;
  readonly screenshot?: (options: { timeout: number }) => Promise<Buffer>;
  readonly newCDPSession?: () => Promise<unknown>;
  /** What the page says of its window, each time it is asked. */
  readonly size?: { width: number; height: number; ratio: number }[];
}) {
  let call = 0;
  let onResized = () => {};
  const on = (event: string, listener: () => void) => {
    if (event === 'Page.frameResized') onResized = listener;
  };
  const detach = vi.fn(() => Promise.resolve());
  const send = vi.fn(async (method: string, _options?: unknown) => {
    if (method === 'Page.enable') return {};
    const answer = script.direct[Math.min(call++, script.direct.length - 1)] ?? never;
    return { data: (await answer()).toString('base64') };
  });
  const newCDPSession = vi.fn(
    script.newCDPSession ?? (() => Promise.resolve({ send, detach, on })),
  );
  const screenshot = vi.fn(script.screenshot ?? (() => Promise.resolve(CUT)));
  const viewportSize = vi.fn((): { width: number; height: number } | null => null);
  const page = {
    context: () => ({ newCDPSession }),
    evaluate: async () => script.size?.shift() ?? { width: 640, height: 366, ratio: 1.25 },
    isClosed: () => false,
    screenshot,
    viewportSize,
  } as unknown as Page;
  const captures = () => send.mock.calls.filter(([method]) => method === 'Page.captureScreenshot');
  const resize = () => onResized();
  return { page, captures, resize, detach, newCDPSession, screenshot, viewportSize };
}

const direct = (picture: Buffer) => () => Promise.resolve(picture);
const options = { type: 'png', timeout: 1000 } as const;

describe('createWindowCamera', () => {
  it('takes what the window shows, and not what Playwright cuts out of it', async () => {
    const { page, captures, newCDPSession, screenshot } = makePage({ direct: [direct(WINDOW)] });
    const camera = createWindowCamera(page);

    expect(await camera.take({ type: 'jpeg', quality: 80, timeout: 1000 })).toEqual(WINDOW);
    expect(await camera.take(options)).toEqual(WINDOW);

    expect(captures()).toEqual([
      ['Page.captureScreenshot', { format: 'jpeg', quality: 80 }],
      ['Page.captureScreenshot', { format: 'png', quality: undefined }],
    ]);
    expect(newCDPSession).toHaveBeenCalledTimes(1);
    expect(screenshot).not.toHaveBeenCalled();
  });

  it('is for a page without a size of its own, whenever that is', () => {
    const { page, newCDPSession, viewportSize } = makePage({ direct: [direct(WINDOW)] });
    const camera = createWindowCamera(page);

    expect(camera.isUsable()).toBe(true);
    viewportSize.mockReturnValue({ width: 500, height: 400 });
    expect(camera.isUsable()).toBe(false);
    viewportSize.mockReturnValue(null);
    expect(camera.isUsable()).toBe(true);
    expect(newCDPSession).not.toHaveBeenCalled();
  });

  it('leaves it to Playwright where there is no such thing', async () => {
    const { page, newCDPSession } = makePage({
      direct: [],
      newCDPSession: () => Promise.reject(new Error('CDP session is only available in Chromium')),
    });
    const camera = createWindowCamera(page);

    expect(await camera.take(options)).toEqual(CUT);
    expect(camera.isUsable()).toBe(false);
    expect(newCDPSession).toHaveBeenCalledTimes(1);
  });

  it('takes another when it got the screenshot that the flow is taking', async () => {
    const { page, screenshot } = makePage({
      direct: [direct(WINDOW), direct(WHOLE_PAGE), direct(WINDOW)],
    });
    const camera = createWindowCamera(page);
    await camera.take(options);

    expect(await camera.take(options)).toEqual(WINDOW);
    // Which waits for the flow's own to be done.
    expect(screenshot).toHaveBeenCalledTimes(1);
  });

  it('takes another when the page was laid out for the flow in the middle of it', async () => {
    const spoilt = Buffer.concat([WINDOW, Buffer.from('the top of the page')]);
    const { page, resize } = makePage({
      direct: [
        direct(WINDOW),
        async () => {
          resize();
          return spoilt;
        },
        direct(WINDOW),
      ],
    });
    const camera = createWindowCamera(page);
    await camera.take(options);

    expect(await camera.take(options)).toEqual(WINDOW);
  });

  it('takes the first picture of a window that was resized in the middle of it', async () => {
    const { page, resize, screenshot } = makePage({
      direct: [
        direct(png(1000, 600)),
        async () => {
          resize();
          return WINDOW;
        },
      ],
      size: [
        { width: 800, height: 480, ratio: 1.25 },
        { width: 640, height: 366, ratio: 1.25 },
      ],
    });
    const camera = createWindowCamera(page);

    expect(await camera.take(options)).toEqual(png(1000, 600));
    expect(await camera.take(options)).toEqual(WINDOW);
    expect(screenshot).not.toHaveBeenCalled();
  });

  it('does not use the one it waited for the flow with, unless there is no other', async () => {
    // Playwright's own is off when the page scrolls, and its size does not tell.
    const standIn = Buffer.concat([WINDOW, Buffer.from('off')]);
    const { page, screenshot } = makePage({
      direct: [direct(WINDOW), direct(WHOLE_PAGE), direct(WINDOW), direct(WHOLE_PAGE)],
      screenshot: () => Promise.resolve(standIn),
    });
    const camera = createWindowCamera(page);
    await camera.take(options);

    expect(await camera.take(options)).toEqual(WINDOW);
    expect(screenshot).toHaveBeenCalledTimes(1);

    expect(await camera.take(options)).toEqual(standIn);
    expect(screenshot).toHaveBeenCalledTimes(1 + 3);
  });

  it('has none while there are only others to be had', async () => {
    const { page, screenshot } = makePage({ direct: [direct(WINDOW), direct(WHOLE_PAGE)] });
    const camera = createWindowCamera(page);
    await camera.take(options);

    expect(await camera.take(options)).toBeNull();
    expect(screenshot).toHaveBeenCalledTimes(3);
    expect(camera.isUsable()).toBe(true);
  });

  it('has none, and no error, when the time is up before the flow is done', async () => {
    const slow = () => new Promise<Buffer>((resolve) => setTimeout(resolve, 60, WHOLE_PAGE));
    const { page } = makePage({
      direct: [direct(WINDOW), slow],
      screenshot: () => new Promise((resolve) => setTimeout(resolve, 60, CUT)),
    });
    const camera = createWindowCamera(page);
    await camera.take(options);

    expect(await camera.take({ type: 'png', timeout: 150 })).toBeNull();
  });

  it('stops waiting for the one it waits for the flow with, but lets it finish', async () => {
    // Cut short, it would leave a zoomed window at the wrong size for good.
    const allowed: number[] = [];
    let finish = (): void => undefined;
    const { page } = makePage({
      direct: [direct(WINDOW), direct(WHOLE_PAGE), direct(WHOLE_PAGE), never, direct(WINDOW)],
      screenshot: ({ timeout }) => {
        allowed.push(timeout);
        return new Promise((resolve) => {
          finish = () => resolve(CUT);
        });
      },
    });
    const camera = createWindowCamera(page);
    await camera.take(options);

    // The first two wait for the same one, and the third is stuck behind it.
    const brief = { type: 'png', timeout: 50 } as const;
    for (let take = 0; take < 3; take++) expect(await camera.take(brief)).toBeNull();
    expect(allowed).toHaveLength(1);
    expect(allowed[0]).toBeGreaterThan(500);

    finish();
    expect(await camera.take(options)).toEqual(WINDOW);
  });

  it('holds up the next screenshot of the flow for a second at most', async () => {
    vi.useFakeTimers();
    try {
      // A navigation can leave the camera's without an answer. Playwright only
      // starts the next one when that has had its time.
      let isInTheWay = false;
      const { page } = makePage({
        direct: [direct(WINDOW), direct(WHOLE_PAGE)],
        screenshot: ({ timeout }) => {
          isInTheWay = true;
          return new Promise((_resolve, reject) => {
            setTimeout(() => {
              isInTheWay = false;
              reject(Object.assign(new Error('Timeout exceeded.'), { name: 'TimeoutError' }));
            }, timeout);
          });
        },
      });
      const camera = createWindowCamera(page);
      await camera.take(options);

      const picture = camera.take({ type: 'png', timeout: 500 });
      await vi.advanceTimersByTimeAsync(500);
      expect(await picture).toBeNull();
      expect(isInTheWay).toBe(true);
      await vi.advanceTimersByTimeAsync(500);
      expect(isInTheWay).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('has none when it is stuck behind a screenshot of the whole page', async () => {
    const { page, resize } = makePage({
      direct: [
        direct(WINDOW),
        () => {
          resize();
          return never();
        },
        direct(WINDOW),
      ],
    });
    const camera = createWindowCamera(page);
    await camera.take(options);

    expect(await camera.take({ type: 'png', timeout: 50 })).toBeNull();
    expect(await camera.take(options)).toEqual(WINDOW);
  });

  it('leaves it to Playwright when nothing is ever the size of the window', async () => {
    const { page } = makePage({ direct: [direct(png(300, 200))] });
    const camera = createWindowCamera(page);

    expect(await camera.take(options)).toEqual(CUT);
    expect(camera.isUsable()).toBe(false);
  });

  it('gives a document that has nothing to show yet another moment', async () => {
    const { page } = makePage({ direct: [unpainted, unpainted, direct(WINDOW)] });
    expect(await createWindowCamera(page).take(options)).toEqual(WINDOW);
  });

  it('says so when there is no picture to be had', async () => {
    const { page, captures } = makePage({ direct: [unpainted] });
    const camera = createWindowCamera(page);

    await expect(camera.take(options)).rejects.toThrow('Unable to capture screenshot');
    expect(captures()).toHaveLength(3);
  });

  it('gives up in time on one that never comes back, and asks anew for the next', async () => {
    const { page, detach, newCDPSession } = makePage({ direct: [never, direct(WINDOW)] });
    const camera = createWindowCamera(page);

    const startedAt = Date.now();
    await expect(camera.take({ type: 'png', timeout: 50 })).rejects.toMatchObject({
      name: 'TimeoutError',
    });
    expect(Date.now() - startedAt).toBeLessThan(500);

    expect(await camera.take(options)).toEqual(WINDOW);
    expect(detach).toHaveBeenCalledTimes(1);
    expect(newCDPSession).toHaveBeenCalledTimes(2);
  });

  it('does not wait for a session that never opens', async () => {
    const { page } = makePage({ direct: [], newCDPSession: () => new Promise(() => {}) });
    const camera = createWindowCamera(page);
    await expect(camera.take({ type: 'png', timeout: 50 })).rejects.toMatchObject({
      name: 'TimeoutError',
    });
    camera.close();
  });
});
