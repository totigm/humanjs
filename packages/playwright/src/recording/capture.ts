import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sleep } from '@humanjs/core';
import type { Frame, Page } from 'playwright';
import { startTurns } from '../internal/turns';
import { createFramesDir, removeFramesDir, sweepAbandonedFrames } from './frames-dir';
import { type ImageSize, imageSize } from './image-size';
import type { RecordingQuality } from './index';
import { createWindowCamera } from './window-camera';

/**
 * Consecutive screenshot failures tolerated before the capture loop gives
 * up. Transient misses are survivable and common; persistent failure means
 * something is actually broken, and spinning at the frame rate forever
 * helps nobody.
 */
const MAX_CONSECUTIVE_SCREENSHOT_FAILURES = 10;

/**
 * How long to wait for one screenshot, at least and at most.
 *
 * Chromium never answers a screenshot that a navigation overtakes at the wrong
 * moment, and the page cannot take another one until that one is given up on.
 * At Playwright's own 30 seconds, a recording that starts with a `goto` could
 * lose all of its frames to the first shot. A page that is merely slow gets
 * longer: each timeout doubles the wait, and it stays well above whatever the
 * last screenshot took.
 */
const MIN_SCREENSHOT_WAIT_MS = 500;
const MAX_SCREENSHOT_WAIT_MS = 30_000;

/**
 * How long to wait for the first one. It is taken before the callback starts,
 * so there is no navigation to lose it to, and a browser that was only just
 * launched takes its time.
 */
const FIRST_SCREENSHOT_WAIT_MS = 5000;

/**
 * Longest wait for the second. How long the first took says more about the
 * browser starting than about the page, and the second is the likeliest to be
 * lost to a navigation, so it is not waited for on that evidence.
 *
 * The same goes for the last, which everyone waits for. A page that has not
 * answered for long is given longer each time, and that is no reason to expect
 * an answer now.
 */
const SECOND_SCREENSHOT_WAIT_MS = 2000;

/**
 * How many frames may be on their way to disk at once. Past that the loop
 * waits for one to land before it takes another, so a disk that cannot keep
 * up costs frame rate. Without a limit it costs memory instead, at up to
 * 15 MB a frame.
 */
const MAX_PENDING_WRITES = 4;

/**
 * Whether to print each lost frame's full error as it happens, switched on
 * with `HUMANJS_DEBUG=1`.
 *
 * Off by default because the detail is a Playwright stack trace per frame,
 * for something the reader cannot act on: the recording survives and the
 * neighbouring frame is held a moment longer. The one-line count at the end
 * says everything that is true in general; this is for chasing a specific
 * page that drops more than it should.
 */
function debugEnabled(): boolean {
  const value = process.env.HUMANJS_DEBUG?.trim().toLowerCase();
  return value !== undefined && value !== '' && value !== '0' && value !== 'false';
}

/** The headline of an error — its first line, without the call log or stack. */
function headline(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n')[0]?.trim() || 'unknown error';
}

/**
 * The single line that reports lost frames once a capture has finished.
 *
 * `reason` is the first failure's headline. Later ones are almost always the
 * same protocol error, and `HUMANJS_DEBUG=1` shows every one when they are not.
 */
export function describeDroppedFrames(dropped: number, attempted: number, reason: string): string {
  return (
    `humanjs capture: dropped ${dropped} of ${attempted} frames (${reason}). ` +
    'The recording is otherwise complete; set HUMANJS_DEBUG=1 to see each failure.'
  );
}

/**
 * A captured frame in the timer-based capture session. `tMs` is the
 * wall-clock offset (ms) from the capture start. It stays on screen until the
 * next one: a page that does not change produces no new frames.
 */
export interface CapturedFrame {
  readonly path: string;
  readonly tMs: number;
  /** The size of the picture, which changes when the viewport does. */
  readonly size?: ImageSize;
}

/** Outcome of a finalized capture session. */
export interface CaptureResult {
  readonly dir: string;
  /** Every picture that differed from the one before it, in order. */
  readonly frames: readonly CapturedFrame[];
  readonly startedAtMs: number;
  /** When `stop()` was called. No frame is dated after it. */
  readonly stoppedAtMs: number;
  readonly format: 'jpeg' | 'png';
  readonly fps: number;
  /** The quality preset the capture was made with, if it came from one. */
  readonly preset?: RecordingQuality;
  /**
   * Frames the loop tried to take and lost, to a failed screenshot or a
   * failed write. A shot that a navigation or the end of the recording
   * overtakes is not one of them: the page it was of is gone. `stop()` has
   * already reported the count once on stderr; it is here so a caller can
   * judge for itself whether the take is usable.
   */
  readonly droppedFrames: number;
  /**
   * Removes the temp directory + all frames. Called by `Recording.dispose()`,
   * not by the exporters, which are repeatable and read the frames without
   * consuming them.
   */
  cleanup(): Promise<void>;
}

/** Options for {@link startCapture}. */
export interface StartCaptureOptions {
  /**
   * Per-frame compression. `'png'` is lossless but produces large temp files
   * (~5-15 MB/frame at 1080p). `'jpeg'` with `quality` is the sweet spot —
   * quality 95+ is near-imperceptible.
   *
   * Defaults to `'jpeg'`.
   */
  readonly format?: 'jpeg' | 'png';
  /** JPEG quality (0-100). Ignored for PNG. Defaults to 95. */
  readonly quality?: number;
  /**
   * Target capture rate in frames per second. The actual rate may be lower
   * if individual screenshots take longer than the per-frame budget — we
   * never pile up captures, so a slow disk just lowers effective FPS.
   * Defaults to 30.
   */
  readonly fps?: number;
  /**
   * The quality preset these settings were taken from. Not used here: it is
   * handed on with the result, so that an export can match it by default.
   */
  readonly preset?: RecordingQuality;
}

/** Live handle returned by {@link startCapture}. */
export interface CaptureSession {
  /** Stops the capture loop and returns the assembled frame list. */
  stop(): Promise<CaptureResult>;
  /**
   * Aborts the capture loop without producing a CaptureResult. Used by the
   * error path so the temp dir doesn't linger.
   */
  abort(): Promise<void>;
}

/**
 * Starts a timer-based capture loop that takes a picture of the page at the
 * configured FPS and writes each frame to a temp directory.
 *
 * Timer-based polling is more reliable than CDP `Page.startScreencast` for
 * the HumanJS use case: the browser only fires screencast events when it
 * re-renders, which means long `sleep()` gaps between actions show up as
 * captured-frame gaps too. Polling gives consistent FPS regardless of
 * what the page is doing. A screenshot identical to the last one is not
 * stored again: the frame already on disk simply lasts longer.
 *
 * Resolves with the first picture taken, so that a recording has one whatever
 * the page does next, and so that a `goto` right after cannot overtake it.
 *
 * Caller is responsible for invoking either `stop()` (happy path) or
 * `abort()` (error path) to release resources.
 */
export async function startCapture(
  page: Page,
  options: StartCaptureOptions = {},
): Promise<CaptureSession> {
  const format = options.format ?? 'jpeg';
  const quality = options.quality ?? 95;
  const fps = Math.max(1, Math.min(60, options.fps ?? 30));
  const intervalMs = 1000 / fps;

  // In the background: there may be gigabytes to delete, and none of it has
  // anything to do with this recording.
  void sweepAbandonedFrames();
  const dir = await createFramesDir();
  const frames: CapturedFrame[] = [];
  const ext = format === 'png' ? 'png' : 'jpg';

  let stopped = false;
  let frameIndex = 0;
  // Screenshots that came back, whether or not they were worth keeping.
  let screenshots = 0;
  // The last picture kept, to tell whether the page has changed since.
  let lastKept: Buffer | null = null;
  let screenshotWaitMs = FIRST_SCREENSHOT_WAIT_MS;
  // Reset by every successful screenshot; only an unbroken run counts.
  let consecutiveFailures = 0;
  // Every frame lost over the whole capture, whatever the cause, and why the
  // first one was. Reported once by stop() rather than as they happen.
  let failedScreenshots = 0;
  let failedWrites = 0;
  let firstDropReason: string | null = null;
  // Set when the loop stopped itself after a persistent run of failures.
  let gaveUp = false;
  const debug = debugEnabled();
  // The writes in flight, at most MAX_PENDING_WRITES of them. None rejects: a
  // failed write drops one frame but never blocks the rest of the queue or
  // the abort() cleanup path, which matters when a disk fills up mid-capture.
  const writes = new Set<Promise<void>>();

  /** Stores a frame. If it cannot be stored, it is counted as dropped. */
  const save = async (buf: Buffer, tMs: number): Promise<void> => {
    const idx = frameIndex++;
    const path = join(dir, `frame_${String(idx).padStart(6, '0')}.${ext}`);
    try {
      await writeFile(path, buf);
      frames.push({ path, tMs, size: imageSize(buf) });
    } catch (err) {
      failedWrites += 1;
      firstDropReason ??= headline(err);
      if (debug) console.warn(`humanjs capture: write failed for frame ${idx}:`, err);
      // This picture is not on disk after all, so an identical one that
      // follows is no longer a repeat.
      if (lastKept === buf) lastKept = null;
    }
  };

  // Counts the documents the page has gone through. Chromium drops a shot that
  // is in flight when the next one arrives, or never answers it.
  let navigations = 0;
  const onNavigated = (frame: Frame): void => {
    if (frame === page.mainFrame()) navigations += 1;
  };
  page.on('framenavigated', onNavigated);

  // When the last picture came back. Nothing is known of the page since.
  let seenUntilMs = 0;
  let stoppedAtMs = Number.POSITIVE_INFINITY;

  const camera = createWindowCamera(page);
  // What HumanJS does to the page from here on takes turns with the shots, but
  // for those of the window, which it cannot spoil.
  const turns = startTurns(page, () => !camera.isUsable());

  /** Takes one shot, and stores it unless the page looks the same. Returns why it could not. */
  const shoot = async (): Promise<{ readonly error: unknown } | null> => {
    const shot = {
      type: format,
      quality: format === 'jpeg' ? quality : undefined,
      timeout: screenshotWaitMs,
    };
    /** Keeps the times along with the picture: of two, either may be the one. */
    const dated = async (take: () => Promise<Buffer | null>) => {
      const shotAt = Date.now();
      return { buf: await take(), shotAt, cameBackAt: Date.now() };
    };
    try {
      const { buf, shotAt, cameBackAt } = camera.isUsable()
        ? await dated(() => camera.take(shot))
        : await turns.picture(() => dated(() => page.screenshot(shot)));
      // Not lost: the recording stays at the last picture for a moment.
      if (buf === null) return null;
      screenshotWaitMs = Math.max(MIN_SCREENSHOT_WAIT_MS, 4 * (cameBackAt - shotAt));
      consecutiveFailures = 0;
      screenshots += 1;
      // Once stopped there is no time left to show it in. So it is shown from the
      // frame after the last one that was seen, or from the end if that is before.
      const shownAt = stopped ? Math.min(shotAt, seenUntilMs + intervalMs, stoppedAtMs) : shotAt;
      const tMs = Math.max(0, shownAt - startedAtMs);
      seenUntilMs = cameBackAt;
      if (lastKept === null || !buf.equals(lastKept)) {
        lastKept = buf;
        while (writes.size >= MAX_PENDING_WRITES) await Promise.race(writes);
        const write: Promise<void> = save(buf, tMs).finally(() => {
          writes.delete(write);
        });
        writes.add(write);
      }
      return null;
    } catch (error) {
      return { error };
    }
  };

  /**
   * Counts a shot that failed. Treated the way a failed write is: drop the
   * frame, keep the recording. A single `Page.captureScreenshot` protocol error
   * is ordinary on a page under load — a heavy animation or a font swap is
   * enough — and losing the entire take over one missed frame is the wrong
   * trade.
   */
  const countFailure = (error: unknown): void => {
    consecutiveFailures += 1;
    failedScreenshots += 1;
    if (error instanceof Error && error.name === 'TimeoutError') {
      screenshotWaitMs = Math.min(2 * screenshotWaitMs, MAX_SCREENSHOT_WAIT_MS);
    }
    firstDropReason ??= headline(error);
    // Counted, not printed: one missed frame is nothing the reader can act on,
    // and its error is a twenty-line Playwright trace. stop() reports the total
    // in a single line.
    if (debug) console.warn('humanjs capture: screenshot failed, dropping frame:', error);
    if (consecutiveFailures < MAX_CONSECUTIVE_SCREENSHOT_FAILURES) return;
    // This one is different in kind — the take is cut short — so it is said at
    // once and regardless of the debug switch.
    console.warn(
      `humanjs capture: ${consecutiveFailures} consecutive screenshot failures ` +
        `(${headline(error)}). Capture stops here, so the recording ends early.`,
    );
    gaveUp = true;
    stopped = true;
  };

  /**
   * The same, but for a shot whose page is gone: another `document` is there.
   * To be asked a moment later, because a shot can fail before the navigation
   * that it lost to is announced.
   */
  const countUnlessOvertaken = (failure: { readonly error: unknown }, document: number): void => {
    if (navigations === document && !page.isClosed()) countFailure(failure.error);
  };

  /** Once around the loop: a shot, and the wait until the next one is due. */
  const tick = async (): Promise<void> => {
    const tickStart = Date.now();
    const document = navigations;
    const failure = await shoot();
    // The page going away is terminal — there is nothing left to shoot.
    if (failure !== null && page.isClosed()) stopped = true;
    if (stopped) return;
    const wait = intervalMs - (Date.now() - tickStart);
    if (wait > 0) await sleep(wait);
    if (failure !== null) countUnlessOvertaken(failure, document);
  };

  // Not yet: the first picture is what the recording opens with, at 0, however
  // long it took and however often it was taken.
  let startedAtMs = Number.POSITIVE_INFINITY;
  const first = await shoot();
  if (first === null) {
    screenshotWaitMs = Math.min(screenshotWaitMs, SECOND_SCREENSHOT_WAIT_MS);
  } else {
    screenshotWaitMs = MIN_SCREENSHOT_WAIT_MS;
    countFailure(first.error);
  }
  // It starts here, with that picture on screen.
  startedAtMs = Date.now();
  seenUntilMs = startedAtMs;

  const captureLoop = async (): Promise<void> => {
    if (first === null) await sleep(intervalMs);
    while (!stopped) await tick();
    turns.end();
  };

  // Kick off the loop but don't await — it runs until stop()/abort().
  const loopPromise = captureLoop();

  const finish = async (): Promise<void> => {
    stopped = true;
    await loopPromise;
  };

  /** Lets go of the page, and waits for the disk. */
  const close = async (): Promise<void> => {
    page.off('framenavigated', onNavigated);
    camera.close();
    await Promise.all(writes);
  };

  return {
    async stop(): Promise<CaptureResult> {
      // Before waiting for what is still in flight: the recording ends when it
      // is told to, and the last frame should not be held for the time it
      // takes to write it down.
      stoppedAtMs = Date.now();
      await finish();
      // How it ended is the part people look for, and the pictures so far were
      // asked for before that. However short ago, the page can have changed.
      // This one can be missed too: on a page that does not answer, or when the
      // flow left a slow screenshot of its own running. That is rare, and not
      // worth making everyone wait longer for the end.
      if (!gaveUp && !page.isClosed()) {
        const document = navigations;
        screenshotWaitMs = Math.min(screenshotWaitMs, SECOND_SCREENSHOT_WAIT_MS);
        const failure = await shoot();
        if (failure !== null) {
          await sleep(intervalMs);
          countUnlessOvertaken(failure, document);
        }
      }
      await close();
      const droppedFrames = failedScreenshots + failedWrites;
      // A capture that gave up has already said so, and "otherwise complete"
      // would be untrue of it.
      if (droppedFrames > 0 && !gaveUp) {
        // The ones that came back, including any whose write then failed, and
        // the ones that never did: every frame the loop set out to take.
        const attempted = screenshots + failedScreenshots;
        console.warn(
          describeDroppedFrames(droppedFrames, attempted, firstDropReason ?? 'unknown error'),
        );
      }
      return {
        dir,
        // By their numbers, as they were taken. The last two can have one date.
        frames: [...frames].sort((a, b) => (a.path < b.path ? -1 : 1)),
        startedAtMs,
        stoppedAtMs,
        format,
        fps,
        ...(options.preset !== undefined ? { preset: options.preset } : {}),
        droppedFrames,
        cleanup: () => removeFramesDir(dir),
      };
    },
    async abort(): Promise<void> {
      await finish();
      await close();
      await removeFramesDir(dir).catch(() => undefined);
    },
  };
}
