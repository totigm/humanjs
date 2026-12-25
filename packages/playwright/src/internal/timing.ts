import type { Personality, Rng } from '@humanjs/core';
import type { Speed } from '..';

/**
 * Sleeps for `ms` milliseconds. Resolves immediately if `ms <= 0` so callers
 * can hand the result of `computeDwellTime` straight through without guards.
 */
export function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

/**
 * How much lost time a {@link createPacer} run makes up for. Enough to absorb
 * what the steps themselves take; not so much that a page that froze for a
 * second is followed by a second's worth of keystrokes at once.
 */
const MAX_CATCH_UP_MS = 50;

/** Paces a run of steps, see {@link createPacer}. */
export interface Pacer {
  /** Waits until `ms` after the moment the previous step was due. */
  (ms: number): Promise<void>;
  /**
   * Whether a step `ms` after the previous one is due by now. One that is
   * counts as taken, for a caller that is late and does several at once.
   */
  isDue(ms: number): boolean;
}

/**
 * Paces a run of steps against the clock. The returned function waits until
 * `ms` after the moment the previous step was due, not after it finished.
 *
 * Every step is a round trip to the browser, and one that moves the mouse or
 * turns the wheel takes a whole frame. Sleeping the full planned delay on top
 * of each made long runs take up to several times what was planned.
 *
 * `heldMs` is how long something other than the page can hold a step up. That
 * much more is made up for, by steps that go out together: see `isDue`.
 */
export function createPacer(heldMs = 0): Pacer {
  let due = performance.now();
  const pace = (ms: number) => {
    const now = performance.now();
    due = Math.max(due + ms, now - MAX_CATCH_UP_MS - heldMs);
    return sleep(due - now);
  };
  const isDue = (ms: number) => {
    if (due + ms > performance.now()) return false;
    due += ms;
    return true;
  };
  return Object.assign(pace, { isDue });
}

/**
 * Per-mode timing multiplier applied on top of personality.speed.
 *  - `'human'`:   1    — full humanization
 *  - `'fast'`:    0.5  — accelerated humanization (still humanized, just brisk)
 *  - `'instant'`: 0    — no delays (CI / snapshot mode)
 */
export function speedModeFactor(speed: Speed): number {
  switch (speed) {
    case 'fast':
      return 0.5;
    case 'instant':
      return 0;
    default:
      return 1;
  }
}

/**
 * Computes a dwell time in ms with deterministic jitter and personality scaling.
 *
 *   base   = meanMs
 *   jitter = base × jitterFraction × rand[-1, 1]
 *   total  = (base + jitter) × personality.speed × speedModeFactor(speed)
 *
 * Returns 0 for non-positive inputs so callers can skip the sleep entirely.
 */
export function computeDwellTime(
  meanMs: number,
  jitter: number,
  personality: Personality,
  speed: Speed,
  rng: Rng,
): number {
  if (meanMs <= 0) return 0;
  const jitterMag = meanMs * jitter;
  const offset = rng.nextFloat(-jitterMag, jitterMag);
  return Math.max(0, (meanMs + offset) * personality.speed * speedModeFactor(speed));
}
