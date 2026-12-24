import { careful, createRng, type Point } from '@humanjs/core';
import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import type { TouchGestures } from './gestures';
import { isTouchContext } from './index';
import { swipeScroll } from './swipe';

/** A page whose only behavior is how a trial tap on a missing element ends. */
function pageWhereTrialTap(outcome: 'times out' | 'is refused'): Page {
  const tap = vi.fn(async () => {
    const error = new Error(
      outcome === 'times out'
        ? 'locator.tap: Timeout 50ms exceeded.'
        : 'locator.tap: The page does not support tap. Use hasTouch context option to enable touch support.',
    );
    if (outcome === 'times out') error.name = 'TimeoutError';
    throw error;
  });
  return { locator: vi.fn(() => ({ tap })), touchscreen: {} } as unknown as Page;
}

describe('isTouchContext', () => {
  it('is true when Playwright would tap there — the probe only times out', async () => {
    expect(await isTouchContext(pageWhereTrialTap('times out'))).toBe(true);
  });

  it('is false when Playwright refuses taps on the context', async () => {
    expect(await isTouchContext(pageWhereTrialTap('is refused'))).toBe(false);
  });

  it('is false for a partial page with no touchscreen, without asking it anything', async () => {
    const locator = vi.fn();
    expect(await isTouchContext({ locator } as unknown as Page)).toBe(false);
    expect(locator).not.toHaveBeenCalled();
  });
});

/**
 * A surface that scrolls the way Chromium does under a finger: the first
 * `slop` pixels of each stroke are spent deciding it is a scroll, the rest
 * moves the content, and a finger at rest when it lifts throws nothing.
 */
function fakeSurface(slop: number, max = 10_000) {
  let position = 0;
  let strokeStart: Point | null = null;
  let last: Point | null = null;
  const strokes: number[] = [];
  const gestures: TouchGestures = {
    async down(point) {
      strokeStart = point;
      last = point;
    },
    async move(point) {
      last = point;
    },
    async up() {
      if (!strokeStart || !last) return;
      const travel = strokeStart.y - last.y; // finger up = content scrolls down
      const moved = Math.sign(travel) * Math.max(0, Math.abs(travel) - slop);
      position = Math.min(max, Math.max(0, position + moved));
      strokes.push(travel);
      strokeStart = null;
    },
    async cancel() {
      strokeStart = null;
    },
  };
  return {
    gestures,
    strokes,
    position: async () => position,
    /** Moves the content with no finger on it — a fling arriving late. */
    nudge: (by: number) => {
      position = Math.min(max, Math.max(0, position + by));
    },
  };
}

const area = { x: 0, y: 0, width: 390, height: 664 };
const fastProfile = { ...careful, scroll: { ...careful.scroll, pauseMs: 0, pauseProbability: 0 } };

describe('swipeScroll', () => {
  it('ends within a couple of pixels of the goal despite the slop', async () => {
    const surface = fakeSurface(15);
    const swiped = await swipeScroll({
      gestures: surface.gestures,
      area,
      axis: 'y',
      readPosition: surface.position,
      to: 1500,
      max: 5000,
      personality: fastProfile,
      rng: createRng('swipe'),
      speed: 'instant',
      overshoot: false,
    });
    expect(swiped).toBe(true);
    expect(Math.abs((await surface.position()) - 1500)).toBeLessThanOrEqual(2);
    expect(surface.strokes.length).toBeGreaterThan(1);
  });

  it('learns a larger slop from the first stroke instead of trusting the default', async () => {
    const surface = fakeSurface(40);
    await swipeScroll({
      gestures: surface.gestures,
      area,
      axis: 'y',
      readPosition: surface.position,
      to: 300,
      max: 5000,
      personality: fastProfile,
      rng: createRng('slop'),
      speed: 'instant',
      overshoot: false,
    });
    expect(Math.abs((await surface.position()) - 300)).toBeLessThanOrEqual(2);
  });

  it('reaches further after a stroke too short to get past the slop', async () => {
    // 10px to go on a surface with a 40px slop: the first stroke (10 + the
    // default 15) moves nothing, and that is no reason to give up.
    const surface = fakeSurface(40);
    await swipeScroll({
      gestures: surface.gestures,
      area,
      axis: 'y',
      readPosition: surface.position,
      to: 10,
      max: 5000,
      personality: fastProfile,
      rng: createRng('short'),
      speed: 'instant',
      overshoot: false,
    });
    expect(Math.abs((await surface.position()) - 10)).toBeLessThanOrEqual(2);
  });

  it('waits out a page that coasts after the lift, and still lands', async () => {
    // Like Chromium 131 now and then: the page keeps going after the finger
    // stops, so the first read after a lift is not where it ends up.
    const surface = fakeSurface(15);
    let coast = 0;
    const up = surface.gestures.up;
    surface.gestures.up = async () => {
      await up();
      coast = surface.strokes.length % 2 === 1 ? 60 : 0;
    };
    const readPosition = async () => {
      const at = await surface.position();
      if (coast === 0) return at;
      const late = coast;
      coast = 0;
      surface.nudge(late);
      return at;
    };
    await swipeScroll({
      gestures: surface.gestures,
      area,
      axis: 'y',
      readPosition,
      to: 1400,
      max: 5000,
      personality: fastProfile,
      rng: createRng('coast'),
      speed: 'instant',
      overshoot: false,
    });
    expect(Math.abs((await surface.position()) - 1400)).toBeLessThanOrEqual(2);
  });

  it('scrolls back up with the finger moving down', async () => {
    const surface = fakeSurface(15);
    const args = {
      gestures: surface.gestures,
      area,
      axis: 'y' as const,
      readPosition: surface.position,
      max: 5000,
      personality: fastProfile,
      speed: 'instant' as const,
      overshoot: false,
    };
    await swipeScroll({ ...args, to: 800, rng: createRng('down') });
    await swipeScroll({ ...args, to: 200, rng: createRng('up') });
    expect(Math.abs((await surface.position()) - 200)).toBeLessThanOrEqual(2);
    expect(surface.strokes.at(-1)).toBeLessThan(0);
  });

  it('gives up on a surface that does not move, rather than swiping forever', async () => {
    const stuck: TouchGestures = { down: vi.fn(), move: vi.fn(), up: vi.fn(), cancel: vi.fn() };
    await swipeScroll({
      gestures: stuck,
      area,
      axis: 'y',
      readPosition: async () => 0,
      to: 1000,
      max: 5000,
      personality: fastProfile,
      rng: createRng('stuck'),
      speed: 'instant',
      overshoot: false,
    });
    expect(vi.mocked(stuck.down).mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('declines an area too small to swipe in, touching nothing', async () => {
    const gestures: TouchGestures = { down: vi.fn(), move: vi.fn(), up: vi.fn(), cancel: vi.fn() };
    const swiped = await swipeScroll({
      gestures,
      area: { x: 0, y: 0, width: 300, height: 40 },
      axis: 'y',
      readPosition: async () => 0,
      to: 500,
      max: 5000,
      personality: fastProfile,
      rng: createRng('tiny'),
      speed: 'instant',
      overshoot: false,
    });
    expect(swiped).toBe(false);
    expect(gestures.down).not.toHaveBeenCalled();
  });

  it('places the same strokes for the same seed', async () => {
    const run = async () => {
      const surface = fakeSurface(15);
      await swipeScroll({
        gestures: surface.gestures,
        area,
        axis: 'y',
        readPosition: surface.position,
        to: 1200,
        max: 5000,
        personality: fastProfile,
        rng: createRng('same'),
        speed: 'instant',
      });
      return surface.strokes;
    };
    expect(await run()).toEqual(await run());
  });
});
