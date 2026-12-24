import { careful, createRng } from '@humanjs/core';
import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockScroller } from '../internal/mock-scroll';
import { startTurns } from '../internal/turns';
import { executeScroll } from './index';

/** What a turn of the wheel takes the browser. */
const WHEEL_MS = 12;

const after = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * What a scroll does while pictures are taken of the page. That they show it
 * where it is takes a browser: `../recording/scrolling.integration.test.ts`.
 */
describe('a scroll that is being recorded', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * Scrolls a page down. If a picture takes `pictureMs`, one is taken after the
   * other, and the page is seen to move `arrivalMs` after the wheel turned.
   */
  async function scroll(pictureMs?: number, arrivalMs = 0) {
    const scroller = mockScroller();
    let isTaking = false;
    const wheel: { readonly delta: number; readonly duringPicture: boolean }[] = [];
    const page = {
      evaluate: async (question: unknown, arg?: { readonly frames?: number }) => {
        if (arg?.frames !== undefined) await after(arrivalMs);
        return scroller.evaluate(question, arg);
      },
      mouse: {
        wheel: async (_x: number, delta: number) => {
          wheel.push({ delta, duringPicture: isTaking });
          await after(WHEEL_MS);
          scroller.position += delta;
        },
      },
    } as unknown as Page;

    let isOver = false;
    let pictures = 0;
    const capture = async (takeMs: number) => {
      const capturing = startTurns(page);
      while (!isOver) {
        await capturing.picture(async () => {
          isTaking = true;
          pictures += 1;
          await after(takeMs);
          isTaking = false;
        });
      }
      capturing.end();
    };
    if (pictureMs !== undefined) void capture(pictureMs);

    const rng = createRng('seed');
    const position = { x: 0, y: 0 };
    const done = executeScroll(
      { by: 1500 },
      {
        page,
        personality: careful,
        rng,
        sideRng: createRng('side'),
        speed: 'human',
        getMousePosition: () => position,
        setMousePosition: () => undefined,
      },
    ).finally(() => {
      isOver = true;
    });
    await vi.advanceTimersByTimeAsync(20_000);
    const { to, durationMs } = await done;
    return { to, durationMs, wheel, pictures, nextDraw: rng.next() };
  }

  it.each([
    [20, 0],
    [60, 17],
    [200, 17],
    [20, 90],
  ])(
    'turns the wheel between pictures of %i ms, and is over when it would have been (%i ms to arrive)',
    async (pictureMs, arrivalMs) => {
      const plain = await scroll();
      const recorded = await scroll(pictureMs, arrivalMs);

      expect(recorded.wheel.filter((turn) => turn.duringPicture)).toEqual([]);
      expect(recorded.wheel.length).toBeLessThan(plain.wheel.length);
      expect(recorded.to).toBe(plain.to);
      // The last step can fall due just after the one before it was sent.
      const oneStepMs = pictureMs + WHEEL_MS + arrivalMs;
      expect(recorded.durationMs).toBeLessThanOrEqual(plain.durationMs + 2 * oneStepMs);
      // One in between any two steps, so nothing is skipped over unseen.
      expect(recorded.pictures).toBeGreaterThanOrEqual(recorded.wheel.length);
      // The rest of a seeded session goes on as it would have.
      expect(recorded.nextDraw).toBe(plain.nextDraw);
    },
  );
});
