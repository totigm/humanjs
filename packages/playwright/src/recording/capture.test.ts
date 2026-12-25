import { EventEmitter } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeDroppedFrames, startCapture } from './capture';

// `writeFile` is wrapped, not replaced: every call still reaches the real
// one unless a test scripts a failure for it.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, writeFile: vi.fn(actual.writeFile) };
});

/**
 * A page whose screenshot behaviour is scripted per call, so the loop's
 * failure handling can be driven deterministically.
 */
function makePage(behaviour: {
  screenshot: (call: number) => Promise<Buffer>;
  isClosed?: () => boolean;
  /** How far the page is scrolled, each time it is asked. */
  scrolledTo?: () => number;
}): { page: Page; calls: () => number; navigate: () => void } {
  let call = 0;
  const events = new EventEmitter();
  const mainFrame = {};
  const page = {
    on: events.on.bind(events),
    off: events.off.bind(events),
    mainFrame: () => mainFrame,
    viewportSize: () => ({ width: 800, height: 600 }),
    evaluate: async () => ({ x: 0, y: behaviour.scrolledTo?.() ?? 0 }),
    screenshot: () => {
      const n = call++;
      return behaviour.screenshot(n);
    },
    isClosed: behaviour.isClosed ?? ((): boolean => false),
  } as unknown as Page;
  return { page, calls: () => call, navigate: () => events.emit('framenavigated', mainFrame) };
}

/** A picture nobody has seen before, as every shot of a moving page is. */
let pictures = 0;
const frame = (): Promise<Buffer> => Promise.resolve(Buffer.from(`picture ${pictures++}`));
const boom = (): Promise<Buffer> => Promise.reject(new Error('Unable to capture screenshot'));

/** Waits for real time to pass so the capture loop can tick. */
const tick = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Everything the loop said on stderr, one entry per `console.warn` call. */
const warnings = (): unknown[][] => vi.mocked(console.warn).mock.calls;

/** True when a warning carried an Error — which is what prints a stack trace. */
const printedAnError = (): boolean =>
  warnings().some((args) => args.some((arg) => arg instanceof Error));

describe('startCapture failure handling', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('keeps recording after a transient screenshot failure', async () => {
    // One bad frame in the middle of a healthy run. Losing the whole take
    // over it is the regression this guards.
    const { page } = makePage({
      screenshot: (n) => (n === 1 ? boom() : frame()),
    });
    const session = await startCapture(page, { fps: 40 });
    await tick(300);
    const result = await session.stop();

    expect(result.frames.length).toBeGreaterThan(1);
  });

  it('gives up on a screenshot that never comes back, and takes the next one', async () => {
    // What Chromium does to a shot that a navigation overtakes. Playwright
    // would wait 30 seconds for it, with every other shot queued behind.
    const waited: number[] = [];
    const { page } = makePage({ screenshot: () => frame() });
    Object.assign(page, {
      screenshot: ({ timeout }: { timeout: number }) => {
        waited.push(timeout);
        if (waited.length > 3) return frame();
        return new Promise((_, reject) => {
          const late = new Error(`Timeout ${timeout}ms exceeded.`);
          late.name = 'TimeoutError';
          // A thousandth of the real wait: what matters is what was asked for.
          setTimeout(reject, timeout / 1000, late);
        });
      },
    });
    const session = await startCapture(page, { fps: 60 });
    await vi.waitFor(() => expect(waited.length).toBeGreaterThan(5));
    const result = await session.stop();

    // Time for a browser that is only starting. After that, longer after each
    // miss, in case the page is slow and not stuck, and back to the short wait
    // once screenshots arrive on time.
    expect(waited.slice(0, 6)).toEqual([5000, 1000, 2000, 4000, 500, 500]);
    expect(result.droppedFrames).toBe(3);
    expect(result.frames.length).toBeGreaterThan(1);
  });

  it('does not wait long for the last one on a page that has been silent for long', async () => {
    const waited: number[] = [];
    const { page } = makePage({ screenshot: () => frame() });
    Object.assign(page, {
      screenshot: ({ timeout }: { timeout: number }) => {
        waited.push(timeout);
        if (waited.length === 1) return frame();
        return new Promise((_, reject) => {
          const late = new Error(`Timeout ${timeout}ms exceeded.`);
          late.name = 'TimeoutError';
          setTimeout(reject, timeout / 1000, late);
        });
      },
    });
    const session = await startCapture(page, { fps: 60 });
    await vi.waitFor(() => expect(waited).toContain(8000));
    const result = await session.stop();

    expect(waited.at(-1)).toBe(2000);
    await result.cleanup();
  });

  it('does not take a slow start for a slow page', async () => {
    const waited: number[] = [];
    const { page } = makePage({ screenshot: () => frame() });
    Object.assign(page, {
      screenshot: async ({ timeout }: { timeout: number }) => {
        waited.push(timeout);
        if (waited.length === 1) await tick(600);
        return frame();
      },
    });
    const session = await startCapture(page, { fps: 60 });
    await vi.waitFor(() => expect(waited.length).toBeGreaterThan(2));
    await session.stop();

    expect(waited.slice(0, 3)).toEqual([5000, 2000, 500]);
  });

  it('says nothing at all when no frame was lost', async () => {
    const { page } = makePage({ screenshot: () => frame() });
    const session = await startCapture(page, { fps: 40 });
    await tick(200);
    const result = await session.stop();

    expect(result.droppedFrames).toBe(0);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('reports a dropped frame in one line at the end, with no stack trace', async () => {
    const { page, calls } = makePage({ screenshot: (n) => (n === 1 ? boom() : frame()) });
    const session = await startCapture(page, { fps: 40 });
    await tick(300);

    // Nothing while the capture is running: the report belongs to the end.
    expect(console.warn).not.toHaveBeenCalled();
    const result = await session.stop();

    expect(result.droppedFrames).toBe(1);
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toHaveLength(1);
    const line = String(warnings()[0]?.[0]);
    expect(line).not.toContain('\n');
    expect(line).toContain(`dropped 1 of ${calls()} frames`);
    expect(line).toContain('Unable to capture screenshot');
    expect(printedAnError()).toBe(false);
  });

  it('reports scattered misses once, not once per miss', async () => {
    // The shape that printed a twenty-line trace per frame: fail, recover,
    // fail, recover — each failure the first of a new run.
    const { page } = makePage({ screenshot: (n) => (n % 2 === 1 ? boom() : frame()) });
    const session = await startCapture(page, { fps: 60 });
    await tick(600);
    const result = await session.stop();

    expect(result.droppedFrames).toBeGreaterThan(3);
    expect(warnings()).toHaveLength(1);
    expect(String(warnings()[0]?.[0])).toContain(
      `dropped ${result.droppedFrames} of ${result.droppedFrames + result.frames.length} frames`,
    );
    expect(printedAnError()).toBe(false);
  });

  it('counts a frame whose write failed as dropped too', async () => {
    vi.mocked(writeFile).mockRejectedValueOnce(new Error('ENOSPC: no space left on device'));
    const { page } = makePage({ screenshot: () => frame() });
    const session = await startCapture(page, { fps: 40 });
    await tick(200);
    const result = await session.stop();

    expect(result.droppedFrames).toBe(1);
    expect(warnings()).toHaveLength(1);
    expect(String(warnings()[0]?.[0])).toContain(
      `dropped 1 of ${result.frames.length + 1} frames (ENOSPC: no space left on device)`,
    );
  });

  it('prints each failure in full under HUMANJS_DEBUG', async () => {
    vi.stubEnv('HUMANJS_DEBUG', '1');
    const { page } = makePage({ screenshot: (n) => (n === 1 || n === 3 ? boom() : frame()) });
    const session = await startCapture(page, { fps: 40 });
    await tick(300);
    const result = await session.stop();

    const detailed = warnings().filter((args) => args.some((arg) => arg instanceof Error));
    expect(detailed).toHaveLength(2);
    // The summary still closes the capture, after the detail.
    expect(String(warnings().at(-1)?.[0])).toContain(`dropped ${result.droppedFrames} of`);
  });

  it.each(['', '0', 'false'])('treats HUMANJS_DEBUG=%j as off', async (value) => {
    vi.stubEnv('HUMANJS_DEBUG', value);
    const { page } = makePage({ screenshot: (n) => (n === 1 ? boom() : frame()) });
    const session = await startCapture(page, { fps: 40 });
    await tick(200);
    await session.stop();

    expect(printedAnError()).toBe(false);
  });

  it('stops immediately once the page is closed, without warning', async () => {
    let closed = false;
    const { page } = makePage({
      screenshot: (n) => {
        if (n >= 2) {
          closed = true;
          return boom();
        }
        return frame();
      },
      isClosed: () => closed,
    });
    const session = await startCapture(page, { fps: 40 });
    await tick(300);
    const result = await session.stop();

    expect(result.frames.length).toBeGreaterThan(0);
    // A closed page is an expected end, not a fault worth reporting.
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('gives up after a persistent run of failures instead of spinning forever', async () => {
    const { page, calls } = makePage({ screenshot: () => boom() });
    const session = await startCapture(page, { fps: 60 });
    await tick(600);
    await session.stop();

    // Bounded by the consecutive-failure cap, not by how long we waited.
    expect(calls()).toBeLessThanOrEqual(12);
    expect(
      vi
        .mocked(console.warn)
        .mock.calls.some(([msg]) => String(msg).includes('consecutive screenshot failures')),
    ).toBe(true);
  });

  it('says a capture that gave up ended early, and never calls it complete', async () => {
    // A take cut short is a real failure, unlike a missed frame: it is
    // reported the moment it happens, whether or not anyone asked for detail.
    const { page } = makePage({ screenshot: () => boom() });
    const session = await startCapture(page, { fps: 60 });
    await tick(600);
    const result = await session.stop();

    expect(result.frames).toHaveLength(0);
    expect(warnings()).toHaveLength(1);
    const line = String(warnings()[0]?.[0]);
    expect(line).toContain('the recording ends early');
    expect(line).toContain('Unable to capture screenshot');
    expect(line).not.toContain('otherwise complete');
    expect(printedAnError()).toBe(false);
  });

  it('resets the failure count on success, so scattered misses never accumulate', async () => {
    // Fails every other frame: 20+ failures overall, never 10 in a row.
    const { page } = makePage({ screenshot: (n) => (n % 2 === 1 ? boom() : frame()) });
    const session = await startCapture(page, { fps: 60 });
    await tick(600);
    const result = await session.stop();

    expect(result.frames.length).toBeGreaterThan(5);
    expect(
      vi
        .mocked(console.warn)
        .mock.calls.some(([msg]) => String(msg).includes('consecutive screenshot failures')),
    ).toBe(false);
  });
});

describe('startCapture around a navigation, and at both ends', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const picturesOf = ({ frames }: { frames: readonly { path: string }[] }) =>
    Promise.all(frames.map(({ path }) => readFile(path, 'utf8')));

  it('has a picture before anything can happen to the page', async () => {
    let taken = 0;
    const { page } = makePage({
      screenshot: async () => {
        await tick(50);
        taken += 1;
        return frame();
      },
    });
    const session = await startCapture(page, { fps: 1 });
    expect(taken).toBe(1);
    const result = await session.stop();
    expect(result.frames[0]?.tMs).toBe(0);
    await result.cleanup();
  });

  it('opens with the first picture, also of a page that was moving', async () => {
    let y = 0;
    const { page } = makePage({
      screenshot: async (n) => {
        // The first is taken twice, because the page moved during it.
        if (n < 2) await tick(60);
        return Buffer.from(`picture ${n}`);
      },
      scrolledTo: () => y++,
    });
    const session = await startCapture(page, { fps: 30 });
    await tick(200);
    const result = await session.stop();

    expect(result.frames[0]?.tMs).toBe(0);
    expect((await picturesOf(result)).slice(0, 3)).toEqual(['picture 1', 'picture 2', 'picture 3']);
    await result.cleanup();
  });

  it('shows how it ended, also when the flow took screenshots until then', async () => {
    /** A PNG of the window or of the page, as far as its header goes. */
    const png = (height: number, content: string) => {
      const header = Buffer.alloc(24);
      header.writeUInt32BE(0x89504e47, 0);
      header.writeUInt32BE(800, 16);
      header.writeUInt32BE(height, 20);
      return Buffer.concat([header, Buffer.from(content)]);
    };
    let direct = png(600, 'before');
    const { page, calls } = makePage({ screenshot: async () => png(4000, 'whole page') });
    const send = async (method: string) => {
      await tick(5);
      return method === 'Page.captureScreenshot' ? { data: direct.toString('base64') } : {};
    };
    Object.assign(page, {
      viewportSize: () => null,
      evaluate: async () => ({ width: 800, height: 600, ratio: 1 }),
      context: () => ({ newCDPSession: async () => ({ on() {}, send, detach: async () => {} }) }),
    });
    const session = await startCapture(page, { fps: 2, format: 'png' });
    direct = png(4000, 'whole page');
    // A shot tries three times, and then it is half a second until the next. So
    // none is under way that gets to see how it ended.
    while (calls() < 3) await tick(1);
    const stopping = session.stop();
    direct = png(600, 'after');
    const result = await stopping;

    const pictures = await Promise.all(result.frames.map(({ path }) => readFile(path)));
    expect(pictures).toEqual([png(600, 'before'), png(600, 'after')]);
    expect(result.droppedFrames).toBe(0);
    await result.cleanup();
  });

  it('shows how it ended, also when a navigation overtook the picture taken again', async () => {
    let y = 0;
    let endFlow = () => {};
    const flowEnded = new Promise<void>((resolve) => {
      endFlow = resolve;
    });
    const { page, calls, navigate } = makePage({
      screenshot: async (n) => {
        // As long as a picture takes, so that no two are of the same moment.
        await tick(20);
        if (n === 0) return Buffer.from('start');
        if (n === 1) {
          y = 300;
          return Buffer.from('old page');
        }
        if (n > 2) return Buffer.from('new page');
        navigate();
        await flowEnded;
        return boom();
      },
      scrolledTo: () => y,
    });
    const session = await startCapture(page, { fps: 30 });
    while (calls() < 3) await tick(1);
    const stopping = session.stop();
    endFlow();
    const result = await stopping;

    expect(await picturesOf(result)).toEqual(['start', 'old page', 'new page']);
    expect(result.droppedFrames).toBe(0);
    await result.cleanup();
  });

  it('dates a picture by when it was taken, when the one instead of it failed', async () => {
    let y = 0;
    const startedAt: number[] = [];
    const { page } = makePage({
      screenshot: async (n) => {
        startedAt.push(Date.now());
        if (n === 1) y = 300;
        await tick(40);
        return n === 2 ? boom() : Buffer.from(`picture ${n}`);
      },
      scrolledTo: () => y,
    });
    const session = await startCapture(page, { fps: 30 });
    await tick(150);
    const result = await session.stop();

    expect((await picturesOf(result))[1]).toBe('picture 1');
    const shownAt = result.startedAtMs + (result.frames[1]?.tMs ?? 0);
    expect(shownAt - (startedAt[1] ?? 0)).toBeLessThan((startedAt[2] ?? 0) - shownAt);
    expect(result.droppedFrames).toBe(0);
    await result.cleanup();
  });

  it.each(['before', 'after'])(
    'a shot that a navigation overtakes is not a lost frame, told %s it fails',
    async (when) => {
      const { page, navigate } = makePage({
        screenshot: async (n) => {
          if (n !== 1) return frame();
          if (when === 'before') navigate();
          else setTimeout(navigate, 2);
          return boom();
        },
      });
      const session = await startCapture(page, { fps: 40 });
      await tick(200);
      const result = await session.stop();

      expect(result.droppedFrames).toBe(0);
      expect(console.warn).not.toHaveBeenCalled();
      await result.cleanup();
    },
  );

  it('still reports a real failure on a page that navigated', async () => {
    const { page, calls, navigate } = makePage({
      screenshot: async (n) => {
        if (n === 1) navigate();
        return n === 1 || n === 4 ? boom() : frame();
      },
    });
    const session = await startCapture(page, { fps: 40 });
    await vi.waitFor(() => expect(calls()).toBeGreaterThan(6));
    const result = await session.stop();

    expect(result.droppedFrames).toBe(1);
    expect(warnings()).toHaveLength(1);
    await result.cleanup();
  });

  it('keeps the shot that was in flight when it was told to stop', async () => {
    const { page, calls } = makePage({
      screenshot: async (n) => {
        if (n > 0) await tick(80);
        return Buffer.from(n === 0 ? 'start' : 'end');
      },
    });
    const session = await startCapture(page, { fps: 60 });
    await vi.waitFor(() => expect(calls()).toBe(2));
    const result = await session.stop();

    expect(await picturesOf(result)).toEqual(['start', 'end']);
    expect(result.droppedFrames).toBe(0);
    await result.cleanup();
  });

  it('shows how it ended, also when the page changed during the last shot of the flow', async () => {
    let showing = 'before';
    const { page, calls } = makePage({
      screenshot: async () => {
        const picture = Buffer.from(showing);
        await tick(60);
        return picture;
      },
    });
    const session = await startCapture(page, { fps: 60 });
    await vi.waitFor(() => expect(calls()).toBe(2));
    showing = 'after';
    const result = await session.stop();

    expect(await picturesOf(result)).toEqual(['before', 'after']);
    expect(result.frames[1]?.tMs).toBeLessThanOrEqual(result.stoppedAtMs - result.startedAtMs);
    await result.cleanup();
  });

  it.each([
    [0, 'overtakes'],
    [1, 'has nothing to do with'],
  ])('counts %d lost when a navigation %s the closing picture', async (lost, relation) => {
    let hasEnded = false;
    const { page, navigate } = makePage({
      screenshot: async () => {
        if (!hasEnded) return Buffer.from('the page');
        // Announced just after the shot has failed, as it can be.
        if (relation === 'overtakes') setTimeout(navigate, 2);
        return boom();
      },
    });
    const session = await startCapture(page, { fps: 60 });
    await tick(50);
    hasEnded = true;
    const result = await session.stop();

    expect(await picturesOf(result)).toEqual(['the page']);
    expect(result.droppedFrames).toBe(lost);
    expect(warnings()).toHaveLength(lost);
    await result.cleanup();
  });

  it.each([
    ['comes back', 'the page'],
    ['is overtaken by a navigation', 'the page after'],
  ])('ends after the last picture, when the one taken again %s', async (_how, last) => {
    let y = 0;
    const { page, calls, navigate } = makePage({
      screenshot: async (n) => {
        if (n === 0) return Buffer.from('start');
        if (n === 1) {
          // Told to stop during this one, so it is taken again after the end.
          await tick(80);
          y = 300;
          return Buffer.from('overtaken');
        }
        await tick(20);
        if (n === 2 && last === 'the page after') {
          navigate();
          return boom();
        }
        return Buffer.from(last);
      },
      scrolledTo: () => y,
    });
    const session = await startCapture(page, { fps: 30 });
    await vi.waitFor(() => expect(calls()).toBe(2));
    const result = await session.stop();

    expect((await picturesOf(result)).at(-1)).toBe(last);
    const durationMs = result.stoppedAtMs - result.startedAtMs;
    for (const { tMs } of result.frames) expect(tMs).toBeLessThanOrEqual(durationMs);
    // The first one was on screen until the second was asked for.
    expect(result.frames[1]?.tMs).toBeGreaterThan(20);
    expect(result.droppedFrames).toBe(0);
    await result.cleanup();
  });

  it('ends when it is told to, however long the last picture takes', async () => {
    const { page, calls } = makePage({
      screenshot: async (n) => {
        if (n > 0) await tick(120);
        return Buffer.from(n === 0 ? 'start' : 'end');
      },
    });
    const session = await startCapture(page, { fps: 60 });
    await vi.waitFor(() => expect(calls()).toBe(2));
    await tick(60);
    const toldAtMs = Date.now();
    const result = await session.stop();

    expect(await picturesOf(result)).toEqual(['start', 'end']);
    expect(result.stoppedAtMs - toldAtMs).toBeLessThan(20);
    await result.cleanup();
  });

  it('takes the last picture again when the one in flight never came back', async () => {
    // A `goto` and a click at `speed: 'instant'` are over before a stuck shot is.
    let giveUp = (): void => undefined;
    const { page, calls, navigate } = makePage({
      screenshot: async (n) => {
        if (n === 0) return Buffer.from('blank');
        if (n > 1) return Buffer.from('the page');
        navigate();
        await new Promise<void>((resolve) => {
          giveUp = resolve;
        });
        return boom();
      },
    });
    const session = await startCapture(page, { fps: 60 });
    await vi.waitFor(() => expect(calls()).toBe(2));
    await tick(30);
    const stopping = session.stop();
    giveUp();
    const result = await stopping;

    expect(await picturesOf(result)).toEqual(['blank', 'the page']);
    // On screen since the shot that failed, not for the last instant only.
    expect(result.stoppedAtMs - result.startedAtMs - (result.frames[1]?.tMs ?? 0)).toBeGreaterThan(
      20,
    );
    expect(result.droppedFrames).toBe(0);
    await result.cleanup();
  });
});

describe('startCapture storage', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(writeFile).mockClear();
  });

  it('stores a page that stands still once, and each change after that', async () => {
    let picture = 'before';
    const { page, calls } = makePage({
      screenshot: () => Promise.resolve(Buffer.from(picture)),
    });
    const session = await startCapture(page, { fps: 60 });
    await vi.waitFor(() => expect(calls()).toBeGreaterThan(5));
    picture = 'after';
    const seen = calls();
    await vi.waitFor(() => expect(calls()).toBeGreaterThan(seen + 5));
    const result = await session.stop();

    expect(await Promise.all(result.frames.map(({ path }) => readFile(path, 'utf8')))).toEqual([
      'before',
      'after',
    ]);
    // The gap between the two is what says how long the first one lasted.
    expect(result.frames[1]?.tMs).toBeGreaterThan(result.frames[0]?.tMs ?? 0);
    await result.cleanup();
  });

  it('keeps a repeated picture when the first copy never reached the disk', async () => {
    vi.mocked(writeFile).mockRejectedValueOnce(new Error('EIO'));
    const { page, calls } = makePage({ screenshot: () => Promise.resolve(Buffer.from('same')) });
    const session = await startCapture(page, { fps: 60 });
    await vi.waitFor(() => expect(calls()).toBeGreaterThan(5));
    const result = await session.stop();

    expect(result.droppedFrames).toBe(1);
    expect(result.frames).toHaveLength(1);
    await result.cleanup();
  });

  it('waits for the disk instead of piling frames up in memory', async () => {
    let release = (): void => {};
    const diskIsBack = new Promise<void>((resolve) => {
      release = resolve;
    });
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let asked = 0;
    vi.mocked(writeFile).mockImplementation(async (...args) => {
      asked += 1;
      await diskIsBack;
      return actual.writeFile(...args);
    });

    const { page, calls } = makePage({ screenshot: () => frame() });
    const session = await startCapture(page, { fps: 60 });
    await vi.waitFor(() => expect(asked).toBe(4));
    await tick(200);
    // Four on their way to disk and one in hand; at 60 fps an unbounded loop
    // would be past a dozen by now.
    expect(asked).toBe(4);
    expect(calls()).toBeLessThanOrEqual(5);

    release();
    await vi.waitFor(() => expect(asked).toBeGreaterThan(8));
    const result = await session.stop();
    // Slow is not lost.
    expect(result.droppedFrames).toBe(0);
    expect(result.frames.length).toBe(asked);
    await result.cleanup();
  });
});

describe('describeDroppedFrames', () => {
  it('fits on one line and names the count, the total and the cause', () => {
    const line = describeDroppedFrames(3, 180, 'page.screenshot: Unable to capture screenshot');
    expect(line).not.toContain('\n');
    expect(line).toContain(
      'dropped 3 of 180 frames (page.screenshot: Unable to capture screenshot)',
    );
  });

  it('points at the switch that shows the detail', () => {
    expect(describeDroppedFrames(1, 2, 'x')).toContain('HUMANJS_DEBUG=1');
  });
});
