/// <reference lib="dom" />

import type { Locator } from 'playwright';
import { LOOK_TIMEOUT_MS, untilPageAnswers } from './spot';

/** Something with a scrollbar of its own that an element is scrolled out of. */
export interface HidingPanel {
  /** Where the search for the next one goes on from. */
  readonly order: number;
  readonly axis: 'x' | 'y';
  readonly panel: Locator;
  /** How far the panel is from showing the element in its middle. */
  readonly by: number;
  /** The panel is an embedded document, and not an element in one. */
  readonly isDocument: boolean;
}

/**
 * Finds the innermost panel that hides an element: a list, a sidebar, a modal
 * body, an embedded document. `null` when nothing does. The page itself does
 * not count.
 *
 * Its coordinates do not say so. An element far down a list has a position far
 * down the page, or on it, over something else, and scrolling the page to it
 * takes the list off the screen.
 *
 * `after` continues from one that was found before, so that a panel which
 * could not show the element is not tried forever. Panels around a shadow root
 * the element is in are not found.
 */
export async function findHidingPanel(locator: Locator, after = 0): Promise<HidingPanel | null> {
  await untilPageAnswers(locator);
  const found = await locator
    .evaluate(findHidingPanelInPage, after, { timeout: LOOK_TIMEOUT_MS })
    .catch(() => null);
  if (!found) return null;
  const { up, ...hiding } = found;
  return { ...hiding, panel: locator.locator(`xpath=ancestor::*[${up}]`) };
}

/** Runs in the browser via `locator.evaluate`, so it has to be self-contained. */
export function findHidingPanelInPage(element: Element, after: number) {
  const box = element.getBoundingClientRect();
  const middle = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  const scroller = document.scrollingElement;
  // Nothing scrolls what is fixed to the window.
  if (getComputedStyle(element).position === 'fixed') return null;

  let up = 0;
  for (let node = element.parentElement; node; node = node.parentElement) {
    up += 1;
    const isDocument = node === scroller;
    // From here on it is the page, also when that scrolls in its body.
    if (window === window.top && (isDocument || node === document.body)) return null;
    const style = getComputedStyle(node);
    const area = node.getBoundingClientRect();

    for (const axis of ['y', 'x'] as const) {
      const order = up * 2 + (axis === 'x' ? 1 : 0);
      if (order <= after) continue;
      const isX = axis === 'x';
      const visible = isX ? node.clientWidth : node.clientHeight;
      if ((isX ? node.scrollWidth : node.scrollHeight) <= visible) continue;
      if (!isDocument) {
        const overflow = isX ? style.overflowX : style.overflowY;
        if (!/auto|scroll|overlay/.test(overflow)) continue;
        // The window takes over the body's scrollbar, unless the root has its own.
        if (node === document.body) {
          const root = getComputedStyle(document.documentElement);
          if ((isX ? root.overflowX : root.overflowY) === 'visible') continue;
        }
      }
      const start = isDocument ? 0 : isX ? area.left + node.clientLeft : area.top + node.clientTop;
      const at = middle[axis];
      if (at >= start && at <= start + visible) continue;
      return { order, up, axis, by: at - (start + visible / 2), isDocument };
    }
    if (style.position === 'fixed') return null;
  }
  return null;
}
