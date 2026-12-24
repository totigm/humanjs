import { vi } from 'vitest';

/**
 * Test support for the mocked-`Page` unit tests. Not part of the build.
 *
 * Something that scrolls, as far as the scroll executor can tell from outside:
 * it has a position, moves when it is told to, and answers the questions the
 * executor asks through `evaluate`. Those are told apart by the shape of their
 * argument, so a change to one in `../scroll` has to be made here too.
 *
 * What a real page does with the same input — edges, snapping, animation,
 * other scrollers — is what `../scroll/scroll.integration.test.ts` is for.
 */
export function mockScroller(
  options: { position?: number; viewport?: number; total?: number } = {},
) {
  const viewport = options.viewport ?? 720;
  const total = options.total ?? 5000;
  /** Positions it was put at in one go. */
  const jumps: number[] = [];
  /** Distances it was stepped by, without a wheel. */
  const steps: number[] = [];

  const scroller = {
    position: options.position ?? 0,
    jumps,
    steps,
    evaluate: vi.fn(async (_fn: unknown, arg?: unknown): Promise<unknown> => {
      // The axis alone: the geometry read.
      if (typeof arg === 'string') return { current: scroller.position, viewport, total };
      const args = (arg ?? {}) as { pos?: number; delta?: number; x?: number };
      if (args.pos !== undefined) {
        jumps.push(args.pos);
        scroller.position = args.pos;
        return scroller.position;
      }
      // A cursor position: whether it rests on another scroller. Never here.
      if (args.x !== undefined) return false;
      if (args.delta !== undefined) {
        steps.push(args.delta);
        scroller.position += args.delta;
        return undefined;
      }
      // No argument: `window.scrollY`, read around a drag.
      return scroller.position;
    }),
  };
  return scroller;
}
