import { bezierPath, humanizePath, type Personality, type Point, type Rng } from '@humanjs/core';
import type { Page } from 'playwright';
import type { Speed } from '../index';
import { createPacer, speedModeFactor } from './timing';

/** What it takes to walk the session's cursor somewhere. */
export interface CursorContext {
  readonly page: Page;
  readonly personality: Personality;
  readonly rng: Rng;
  /**
   * A second stream, derived from the same seed, for motion that comes on top
   * of the sequence `rng` produces. Drawing it from `rng` would shift every
   * draw after it, and with them the rest of a seeded session.
   */
  readonly sideRng: Rng;
  readonly speed: Speed;
  /** Last known mouse position — used as the path start. */
  readonly getMousePosition: () => Point;
  /** Updates the last known mouse position after a move/click. */
  readonly setMousePosition: (point: Point) => void;
}

/**
 * Walks a humanized Bezier path from the current mouse position to `to`.
 * Always makes the same number of draws from `rng`, whatever the distance.
 */
export async function walkCursorTo(
  to: Point,
  ctx: CursorContext,
  rng: Rng = ctx.rng,
): Promise<void> {
  const rawPath = bezierPath(ctx.getMousePosition(), to, rng, {
    curvature: ctx.personality.mouse.curvature,
  });
  const path = humanizePath(rawPath, rng);
  const travelMs = computeTravelTime(path, ctx.personality, ctx.speed, rng);
  await walkMouseAlongPath(ctx.page, path, travelMs);
}

/**
 * Travel time in ms for the given path.
 *
 *   base = (totalDistance / 1000) * Personality.mouse.travelTimeMs
 *   jitter = base * Personality.mouse.travelTimeJitter * rand[-1, 1]
 *   total = (base + jitter) * Personality.speed * speedModeFactor
 */
export function computeTravelTime(
  path: readonly Point[],
  personality: Personality,
  speed: Speed,
  rng: Rng,
): number {
  let distance = 0;
  for (let i = 1; i < path.length; i++) {
    const prev = path[i - 1];
    const curr = path[i];
    if (!prev || !curr) continue;
    distance += Math.hypot(curr.x - prev.x, curr.y - prev.y);
  }

  const baseTime = (distance / 1000) * personality.mouse.travelTimeMs;
  const jitterMag = baseTime * personality.mouse.travelTimeJitter;
  const jitter = rng.nextFloat(-jitterMag, jitterMag);
  const total = (baseTime + jitter) * personality.speed * speedModeFactor(speed);
  return Math.max(0, total);
}

/**
 * Walks the mouse along `path` over `durationMs`, evenly spacing the steps.
 * Generic helper used by both the click executor (which derives `durationMs`
 * from `personality.mouse.travelTimeMs`) and the read executor (which uses
 * the reading dwell duration so the cursor finishes its scan exactly as the
 * dwell elapses).
 *
 * The browser takes one frame to handle each point, so a path cannot be walked
 * in less than about 17 ms per point however short `durationMs` is.
 *
 * - Empty path is a no-op.
 * - `durationMs <= 0` jumps through the path without inter-step delays
 *   (matches `speed: 'instant'` behavior).
 */
export async function walkMouseAlongPath(
  page: Page,
  path: readonly Point[],
  durationMs: number,
): Promise<void> {
  if (path.length === 0) return;
  const stepDelayMs = path.length > 1 && durationMs > 0 ? durationMs / (path.length - 1) : 0;
  const pace = createPacer();

  for (let i = 0; i < path.length; i++) {
    const point = path[i];
    if (!point) continue;
    await page.mouse.move(point.x, point.y);
    if (i < path.length - 1 && stepDelayMs > 0) {
      await pace(stepDelayMs);
    }
  }
}
