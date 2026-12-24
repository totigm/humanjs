/// <reference lib="dom" />

import type { Point } from '@humanjs/core';
import type { Locator } from 'playwright';

/** Bounding box returned by Playwright's `Locator.boundingBox()`. */
export interface BoundingBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Where the cursor is headed: a spot, and the box it was chosen inside. */
export interface Aim {
  readonly box: BoundingBox;
  readonly point: Point;
}

/** What the page says about the spot an action is aimed at. */
export interface Spot {
  /** The spot itself, moved onto the element if the one asked about was beside it. */
  readonly point: Point;
  /**
   * The same spot as the `position` option of `locator.click()`, so that
   * Playwright lands on exactly the pixel the cursor is resting on.
   */
  readonly position: Point;
  /** Whether the element can be seen there: not scrolled out of a panel or the window. */
  readonly isOnElement: boolean;
  /** Whether something else is on top of it, that would take the press. */
  readonly isCovered: boolean;
  /**
   * Whether the element is in an embedded document, which cannot know what the
   * page around it has put on top of it.
   */
  readonly isEmbedded: boolean;
}

/** A place in a box, as the fraction of the way across it. */
interface Fraction {
  readonly x: number;
  readonly y: number;
}

/**
 * Every look at the page here is for something that was there a moment ago.
 * Not a wait for the element to return, which is for the action itself to do,
 * and to report. See {@link untilPageAnswers} for a page that is busy.
 */
export const LOOK_TIMEOUT_MS = 500;

/** Longer than a page is usually busy without a break. */
const BUSY_PAGE_MS = 2_000;

/**
 * Waits for a page in the middle of something to be done with it, so that the
 * time for a look goes to finding the element. A page answers nothing while its
 * scripts run, and that is when things move: a look that gives up then takes
 * the target for one that held still.
 */
export async function untilPageAnswers(locator: Locator): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const tooBusy = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, BUSY_PAGE_MS);
  });
  try {
    await Promise.race([locator.page().evaluate(() => undefined), tooBusy]);
  } catch {
    // It is navigating, or closed. The look will find that out.
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Asks the page about the spot `aim` points at.
 *
 * An element does not always fill its box. A link that wraps onto a second
 * line has a box around both lines, and the middle of that box can be the text
 * next to it; the corners of a rotated or round element are not the element. A
 * spot that misses is moved: into the first line of a wrapped element, where
 * Playwright would click it, or towards the middle of any other.
 *
 * `null` for an element that cannot be read, because it has just gone away.
 */
export async function inspectSpot(locator: Locator, { box, point }: Aim): Promise<Spot | null> {
  const asked: Fraction = {
    x: box.width > 0 ? (point.x - box.x) / box.width : 0.5,
    y: box.height > 0 ? (point.y - box.y) / box.height : 0.5,
  };
  await untilPageAnswers(locator);
  const seen = await locator
    .evaluate(inspectInPage, asked, { timeout: LOOK_TIMEOUT_MS })
    .catch(() => null);
  if (!seen) return null;
  const { moved, border, isOnElement, isCovered, isEmbedded } = seen;
  const spot = moved ? { x: box.x + moved.x * box.width, y: box.y + moved.y * box.height } : point;
  return {
    point: spot,
    // `position` is measured from the element's padding box while
    // `boundingBox()` describes its border box, so the border has to come off.
    position: { x: spot.x - box.x - border.left, y: spot.y - box.y - border.top },
    isOnElement,
    isCovered,
    isEmbedded,
  };
}

/** Runs in the browser via `locator.evaluate`, so it has to be self-contained. */
function inspectInPage(element: Element, asked: Fraction) {
  const box = element.getBoundingClientRect();
  const root = element.getRootNode() as Document | ShadowRoot;
  const within = (rect: DOMRect, { x, y }: Fraction) => ({
    x: rect.left + x * rect.width,
    y: rect.top + y * rect.height,
  });
  // Playwright presses an icon or a label inside a button by pressing the button.
  const pressed = element.closest('button, [role=button], a, [role=link]') ?? element;
  // Everything at the point, whatever lies on top: an element that is covered
  // is still there, and dodging what covers it is not what was asked for.
  const isOn = ({ x, y }: { x: number; y: number }) =>
    root.elementsFromPoint(x, y).some((hit) => pressed.contains(hit));

  let spot = within(box, asked);
  let isOnElement = isOn(spot);
  let moved: Fraction | null = null;
  if (!isOnElement) {
    const lines = Array.from(element.getClientRects()).filter(
      (rect) => rect.width * rect.height > 1,
    );
    const part = lines.length > 1 && lines[0] ? lines[0] : box;
    for (const spread of [1, 0.5, 0.25, 0]) {
      const candidate = within(part, {
        x: 0.5 + (asked.x - 0.5) * spread,
        y: 0.5 + (asked.y - 0.5) * spread,
      });
      if (!isOn(candidate)) continue;
      spot = candidate;
      isOnElement = true;
      moved = { x: (spot.x - box.left) / box.width, y: (spot.y - box.top) / box.height };
      break;
    }
  }

  const style = getComputedStyle(element);
  return {
    moved,
    // Read the way Playwright itself reads it when it turns `position` back
    // into a point, which makes the two conversions cancel exactly instead of
    // drifting by a fraction of a border.
    border: {
      left: Number.parseInt(style.borderLeftWidth, 10) || 0,
      top: Number.parseInt(style.borderTopWidth, 10) || 0,
    },
    isOnElement,
    isCovered: isOnElement && !pressed.contains(root.elementFromPoint(spot.x, spot.y)),
    isEmbedded: window !== window.top,
  };
}
