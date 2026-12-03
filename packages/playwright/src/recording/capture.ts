import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sleep } from '@humanjs/core';
import type { Page } from 'playwright';

/**
 * Consecutive screenshot failures tolerated before the capture loop gives
 * up. Transient misses are survivable and common; persistent failure means
 * something is actually broken, and spinning at the frame rate forever
 * helps nobody.
 */
const MAX_CONSECUTIVE_SCREENSHOT_FAILURES = 10;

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
 * wall-clock offset (ms) from the capture start.
 */
export interface CapturedFrame {
  readonly path: string;
  readonly tMs: number;
}

/** Outcome of a finalized capture session. */
export interface CaptureResult {
  readonly dir: string;
  readonly frames: readonly CapturedFrame[];
  readonly startedAtMs: number;
  readonly stoppedAtMs: number;
  readonly format: 'jpeg' | 'png';
  readonly fps: number;
  /**
   * Frames the loop tried to take and lost, to a failed screenshot or a
   * failed write. `stop()` has already reported the count once on stderr;
   * it is here so a caller can judge for itself whether the take is usable.
   */
  readonly droppedFrames: number;
  /**
   * Removes the temp directory + all frames. Called by `Recording.dispose()`
   * and by the sweep-on-exit handler — not by the exporters, which are
   * repeatable and read the frames without consuming them. Also called
   * directly by the error path in `human.record()` when the callback throws.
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
 * Starts a timer-based capture loop that polls `page.screenshot()` at the
 * configured FPS and writes each frame to a temp directory.
 *
 * Timer-based polling is more reliable than CDP `Page.startScreencast` for
 * the HumanJS use case: the browser only fires screencast events when it
 * re-renders, which means long `sleep()` gaps between actions show up as
 * captured-frame gaps too. Polling gives consistent FPS regardless of
 * what the page is doing.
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

  const dir = await mkdtemp(join(tmpdir(), 'humanjs-capture-'));
  const frames: CapturedFrame[] = [];
  const ext = format === 'png' ? 'png' : 'jpg';

  let stopped = false;
  let frameIndex = 0;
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
  // Collects every in-flight write so stop()/abort() can wait for them to
  // settle. Using `allSettled` (in `finish`) means an individual writeFile
  // failure drops one frame but never blocks the rest of the queue or the
  // abort() cleanup path — important when disk pressure shows up mid-capture.
  const writes: Promise<unknown>[] = [];

  const startedAtMs = Date.now();

  const captureLoop = async (): Promise<void> => {
    while (!stopped) {
      const loopStart = Date.now();
      try {
        const buf = await page.screenshot({
          type: format,
          quality: format === 'jpeg' ? quality : undefined,
        });
        if (stopped) return;
        consecutiveFailures = 0;
        const idx = frameIndex++;
        const path = join(dir, `frame_${String(idx).padStart(6, '0')}.${ext}`);
        const tMs = loopStart - startedAtMs;
        writes.push(
          writeFile(path, buf).then(
            () => {
              frames.push({ path, tMs });
            },
            (err) => {
              // A single failed write drops one frame but doesn't poison the
              // queue — finish()'s `allSettled` keeps the rest moving and lets
              // abort() reach its `rm()` cleanup.
              failedWrites += 1;
              firstDropReason ??= headline(err);
              if (debug) console.warn(`humanjs capture: write failed for frame ${idx}:`, err);
            },
          ),
        );
      } catch (err) {
        if (stopped) return;
        // The page going away is terminal — there is nothing left to shoot.
        if (page.isClosed()) return;
        // Anything else is treated the way a failed write is, a few lines
        // up: drop the frame, keep the recording. A single
        // `Page.captureScreenshot` protocol error is ordinary on a page
        // under load — a heavy animation or a font swap is enough — and
        // losing the entire take over one missed frame is the wrong trade.
        consecutiveFailures += 1;
        failedScreenshots += 1;
        firstDropReason ??= headline(err);
        // Counted, not printed: one missed frame is nothing the reader can
        // act on, and its error is a twenty-line Playwright trace. stop()
        // reports the total in a single line.
        if (debug) console.warn('humanjs capture: screenshot failed, dropping frame:', err);
        if (consecutiveFailures >= MAX_CONSECUTIVE_SCREENSHOT_FAILURES) {
          // This one is different in kind — the take is cut short — so it is
          // said at once and regardless of the debug switch.
          console.warn(
            `humanjs capture: ${consecutiveFailures} consecutive screenshot failures ` +
              `(${headline(err)}). Capture stops here, so the recording ends early.`,
          );
          gaveUp = true;
          stopped = true;
          return;
        }
      }
      const elapsed = Date.now() - loopStart;
      const wait = intervalMs - elapsed;
      if (wait > 0) await sleep(wait);
    }
  };

  // Kick off the loop but don't await — it runs until stop()/abort().
  const loopPromise = captureLoop();

  const finish = async (): Promise<void> => {
    stopped = true;
    await loopPromise;
    // `allSettled` over `writes` makes individual failures non-blocking; the
    // per-write `.then` above already counts them, so callers get a complete
    // (possibly shorter) frames array and stop() can report what is missing.
    await Promise.allSettled(writes);
  };

  return {
    async stop(): Promise<CaptureResult> {
      await finish();
      const stoppedAtMs = Date.now();
      const droppedFrames = failedScreenshots + failedWrites;
      // A capture that gave up has already said so, and "otherwise complete"
      // would be untrue of it.
      if (droppedFrames > 0 && !gaveUp) {
        // `frameIndex` counts screenshots that came back, including any whose
        // write then failed, so adding the ones that never came back gives
        // every frame the loop set out to take.
        const attempted = frameIndex + failedScreenshots;
        console.warn(
          describeDroppedFrames(droppedFrames, attempted, firstDropReason ?? 'unknown error'),
        );
      }
      return {
        dir,
        frames: [...frames].sort((a, b) => a.tMs - b.tMs),
        startedAtMs,
        stoppedAtMs,
        format,
        fps,
        droppedFrames,
        cleanup: () => rm(dir, { recursive: true, force: true }).then(() => undefined),
      };
    },
    async abort(): Promise<void> {
      await finish();
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}
