import type { Point } from '@humanjs/core';
import type { Page } from 'playwright';

/**
 * A finger on the glass, for gestures that last longer than a tap.
 *
 * Playwright's own touch API stops at `tap` — one contact, down and up in
 * the same instant, on every browser. A swipe or a drag needs the contact to
 * stay down while it moves, and the only way to dispatch that as real touch
 * input is the Chrome DevTools Protocol. So this exists on Chromium and
 * nowhere else; callers get `null` on other browsers and fall back to what
 * plain Playwright can do there.
 *
 * The events are the browser's own: trusted `touchstart` / `touchmove` /
 * `touchend`, the matching pointer events with `pointerType: 'touch'`, and
 * native scrolling when the page lets a drag scroll. Nothing is synthesized
 * in the page.
 */
export interface TouchGestures {
  /** Puts the finger down at `point` (viewport coordinates, CSS pixels). */
  down(point: Point): Promise<void>;
  /** Slides the finger, still down, to `point`. */
  move(point: Point): Promise<void>;
  /** Lifts the finger. Safe to call when it is not down. */
  up(): Promise<void>;
  /**
   * Takes the finger away without completing anything: the page gets a
   * `touchcancel`, as it does when a call comes in. For a gesture that cannot
   * go on, where lifting would be a tap on whatever was under it. Safe to call
   * when the finger is not down, or the page is gone.
   */
  cancel(): Promise<void>;
}

/**
 * Opens a {@link TouchGestures} channel for `page`, or resolves to `null`
 * when the browser has no way to dispatch one (anything but Chromium).
 */
export async function openTouchGestures(page: Page): Promise<TouchGestures | null> {
  // A real `Page` always has a context; partial mocks in unit tests may not.
  if (typeof page.context !== 'function') return null;
  let session: Awaited<ReturnType<ReturnType<Page['context']>['newCDPSession']>>;
  try {
    session = await page.context().newCDPSession(page);
  } catch {
    // "CDP session is only available in Chromium".
    return null;
  }

  let isDown = false;
  const dispatch = (
    type: `touch${'Start' | 'Move' | 'End' | 'Cancel'}`,
    points: readonly Point[],
  ) =>
    session.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map((point) => ({ x: point.x, y: point.y })),
    });

  return {
    async down(point) {
      await dispatch('touchStart', [point]);
      isDown = true;
    },
    async move(point) {
      await dispatch('touchMove', [point]);
    },
    async up() {
      if (!isDown) return;
      isDown = false;
      await dispatch('touchEnd', []);
    },
    async cancel() {
      if (!isDown) return;
      isDown = false;
      await dispatch('touchCancel', []).catch(() => undefined);
    },
  };
}
