import { type PersonalityConfig, resolvePersonality } from '@humanjs/core';
import type { Page } from 'playwright';
import { createHuman, type Speed } from '../index';
import type { InstallMouseHelperOptions } from '../mouse-helper';
import { isTouchContext } from '../touch';
import { actionFor, problemWith, secretOf, skipReason } from './actions';
import { startCapture } from './capture';
import { Recording, type Timeline, type TimelineEvent } from './index';
import { describeSettings, timelinePersonality, timelineSpeed } from './settings';

/** Progress callback payload, fired as each step starts and settles. */
export interface ReplayStepUpdate {
  readonly index: number;
  readonly type: string;
  readonly status: 'running' | 'pass' | 'fail' | 'skipped';
  readonly error?: string;
  /** Why the step was passed over, when `status` is `'skipped'`. */
  readonly reason?: string;
}

/** Outcome of a single replayed step. */
export interface ReplayStepResult {
  readonly index: number;
  readonly type: string;
  /**
   * `'skipped'` means nothing was done, because the timeline does not say what
   * to do: an action type this version does not know, a masked input, a read
   * recorded only as a word count, or a step that failed while recording.
   */
  readonly status: 'pass' | 'fail' | 'skipped';
  readonly error?: string;
  /** Why the step was passed over, when `status` is `'skipped'`. */
  readonly reason?: string;
}

/** Outcome of a {@link replayTimeline} run. */
export interface ReplayResult {
  /** `'pass'` when no step failed. Check `skipped` for steps nobody performed. */
  readonly status: 'pass' | 'fail';
  readonly steps: readonly ReplayStepResult[];
  /** How many of `steps` were skipped. */
  readonly skipped: number;
  /** Index of the failing step, when `status` is `'fail'`. */
  readonly failedIndex?: number;
  readonly durationMs: number;
}

/** Options for {@link replayTimeline}. */
export interface ReplayOptions {
  /** Personality for the replay session. Defaults to the timeline's own, then `'careful'`. */
  readonly personality?: PersonalityConfig;
  /** Speed mode. Defaults to the timeline's own, then `'human'` so the replay is watchable. */
  readonly speed?: Speed;
  /** Seed for deterministic motion. Defaults to the timeline's own. */
  readonly seed?: number | string;
  /**
   * The environment variables the timeline may read its secrets from, by name.
   * None unless you say so, and a replay that needs another does not start:
   * the timeline decides which page the text is typed into, so name them for
   * one whose steps you know. {@link timelineSecrets} lists what it asks for.
   */
  readonly secrets?: readonly string[];
  /** Cursor overlay, forwarded to `createHuman` (on by default). */
  readonly cursor?: boolean | InstallMouseHelperOptions;
  /**
   * Called as each step starts (`running`) and settles (`pass` / `fail`). A
   * step with nothing to do is reported once, as `skipped`.
   */
  readonly onStep?: (update: ReplayStepUpdate) => void;
  /** Abort an in-flight replay (checked between steps); rejects with an `AbortError`. */
  readonly signal?: AbortSignal;
}

function abortError(): Error {
  const error = new Error('Replay aborted');
  error.name = 'AbortError';
  return error;
}

/** Accepts a timeline or a bare list of events. The events are copied: callers may own a live list. */
function toEvents(timeline: Timeline | readonly TimelineEvent[]): readonly TimelineEvent[] {
  return [...('events' in timeline ? timeline.events : timeline)];
}

/**
 * The environment variables a timeline reads its secrets from: the ones named
 * in the `params.secret` of its `type` and `paste` steps. For showing them to
 * someone, or for allowing them all in `ReplayOptions.secrets`.
 */
export function timelineSecrets(timeline: Timeline | readonly TimelineEvent[]): string[] {
  const names = toEvents(timeline)
    .filter((event) => event.error === undefined)
    .map(secretOf)
    .filter((name) => name !== undefined);
  return [...new Set(names)];
}

function checkSecrets(events: readonly TimelineEvent[], allowed: readonly string[] = []): void {
  const refused = timelineSecrets(events).filter((name) => !allowed.includes(name));
  if (refused.length === 0) return;
  throw new Error(
    `This timeline reads environment variables it was not allowed to: ${refused.join(', ')}. If it should, name them in the "secrets" option.`,
  );
}

/**
 * The steps that can pass without a page: two that let time pass, and a check
 * of the address, which Playwright still knows. The others fail by themselves
 * when the browser has quit or somebody closed the window. With one of these at
 * the end, the replay would pass all the same.
 */
const CAN_PASS_WITHOUT_PAGE: ReadonlySet<string> = new Set(['sleep', 'read', 'assert']);

/** The settings a replay runs with: what the caller asks for, then what was recorded. */
function replaySettings(
  timeline: Timeline | readonly TimelineEvent[],
  options: ReplayOptions,
): { personality: PersonalityConfig; speed: Speed; seed: number | string | undefined } {
  const recorded = 'events' in timeline ? timeline : null;
  return {
    personality: options.personality ?? (recorded ? timelinePersonality(recorded) : 'careful'),
    speed: options.speed ?? (recorded ? timelineSpeed(recorded) : 'human'),
    seed: options.seed ?? recorded?.seed ?? undefined,
  };
}

/**
 * Replay a recorded {@link Timeline} against a live `page`, driving it through
 * the same humanized primitives the exported test uses. Runs each event in
 * order and reports per-step pass/fail; **stops at the first failure** (like a
 * real test). `assert` events are checked with plain Playwright APIs — there's
 * no `@playwright/test` dependency — so they approximate `expect` without its
 * auto-retry on text/url.
 *
 * It moves the way the recording did — same personality, speed and seed —
 * unless `options` say otherwise. A `type` / `paste` step marked with
 * `params.secret` reads its text from that environment variable, which has to
 * be in `options.secrets`, and fails naming it when it is not set.
 *
 * Always resolves with a {@link ReplayResult}; a thrown error means the run
 * itself broke (page closed, or the `signal` aborted → `AbortError`) or never
 * started (a secret that is not allowed), not a step failure. The caller owns
 * `page`: its lifecycle, and its size, which `timeline.viewport` recorded.
 */
export async function replayTimeline(
  page: Page,
  timeline: Timeline | readonly TimelineEvent[],
  options: ReplayOptions = {},
): Promise<ReplayResult> {
  const events = toEvents(timeline);
  const { onStep, signal, cursor } = options;
  if (signal?.aborted) throw abortError();
  checkSecrets(events, options.secrets);

  const human = await createHuman(page, { ...replaySettings(timeline, options), cursor });

  const startedAt = Date.now();
  const steps: ReplayStepResult[] = [];
  const settle = (step: ReplayStepResult): void => {
    steps.push(step);
    onStep?.(step);
  };
  const outcome = () => ({
    steps,
    skipped: steps.filter((step) => step.status === 'skipped').length,
    durationMs: Date.now() - startedAt,
  });

  for (const [index, event] of events.entries()) {
    if (signal?.aborted) throw abortError();
    const { type } = event;
    const reason = skipReason(event);
    if (reason !== null) {
      settle({ index, type, status: 'skipped', reason });
      continue;
    }
    onStep?.({ index, type, status: 'running' });
    try {
      const problem = problemWith(event);
      if (problem !== null) throw new Error(problem);
      await actionFor(type)?.run(event, { human, page });
      if (CAN_PASS_WITHOUT_PAGE.has(type) && page.isClosed()) {
        throw new Error('The page was closed before this step was over.');
      }
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      settle({ index, type, status: 'fail', error });
      return { status: 'fail', failedIndex: index, ...outcome() };
    }
    settle({ index, type, status: 'pass' });
  }

  return { status: 'pass', ...outcome() };
}

/** Options for {@link recordReplay}. */
export interface RecordReplayOptions extends ReplayOptions {
  /** Capture rate in frames per second. Defaults to 30. */
  readonly fps?: number;
  /** JPEG frame quality (0-100). Defaults to 95. */
  readonly quality?: number;
}

/**
 * Replay a recorded {@link Timeline} against a live `page` while capturing
 * frames, and return a {@link Recording} you can export with `toVideo()` /
 * `toGif()`. The humanized cursor is visible by default — the point of the
 * video is to show the motion. Symmetric with `human.record()`: that captures a
 * live callback; this captures a replayed timeline.
 *
 * Returns the `Recording` regardless of whether the replay passed — a failed
 * step just means the video stops there. Pass `onStep` if you need to observe
 * failures, and verify with {@link replayTimeline} first for a clean take. The
 * caller owns `page`'s lifecycle; `toVideo`/`toGif` read frames from disk, so
 * the page can be closed before exporting.
 */
export async function recordReplay(
  page: Page,
  timeline: Timeline | readonly TimelineEvent[],
  options: RecordReplayOptions = {},
): Promise<Recording> {
  const events = toEvents(timeline);
  checkSecrets(events, options.secrets);
  const { personality, seed, speed } = replaySettings(timeline, options);
  const viewport = page.viewportSize() ?? undefined;
  // What `createHuman` settles on for the same page.
  const pointer = (await isTouchContext(page)) ? 'touch' : 'mouse';

  const capture = await startCapture(page, {
    ...(options.fps !== undefined ? { fps: options.fps } : {}),
    ...(options.quality !== undefined ? { quality: options.quality } : {}),
  });
  try {
    await replayTimeline(page, events, { ...options, personality, seed, speed });
  } catch (cause) {
    // Infra failure / abort threw — drop the frames and propagate. A failing
    // *step* doesn't throw (replayTimeline returns a result), so its partial
    // frames are kept below.
    await capture.abort();
    throw cause;
  }
  const result = await capture.stop();

  return new Recording(result, result.startedAtMs, result.stoppedAtMs, {
    ...('events' in timeline && timeline.name !== undefined ? { name: timeline.name } : {}),
    ...describeSettings(resolvePersonality(personality), seed),
    speed,
    pointer,
    viewport,
    events,
  });
}
