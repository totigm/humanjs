/// <reference lib="dom" />

import { planScroll, type ScrollSegment } from '@humanjs/core';
import type { Locator, Page } from 'playwright';
import { type CursorContext, walkCursorTo } from '../internal/mouse-walk';
import { createPacer, sleep, speedModeFactor } from '../internal/timing';
import { MAX_ARRIVAL_MS, type Turns, turnsOf } from '../internal/turns';
import type { TouchGestures } from '../touch/gestures';
import { type SwipeArea, swipeScroll } from '../touch/swipe';

/** Runtime dependencies for a humanized scroll. */
export interface ScrollContext extends CursorContext {
  /**
   * Set when the session's pointer is a finger: the scroll is swiped instead
   * of wheeled. `gestures()` resolves to `null` on browsers that cannot
   * dispatch a touch drag.
   */
  readonly touch?: { gestures(): Promise<TouchGestures | null> };
}

/**
 * What / where to scroll. The chosen axis (`'y'` by default, `'x'` via
 * `options.axis`) decides whether targets resolve along the vertical or
 * horizontal axis.
 *
 *  - `'natural'`: scroll one viewport along the chosen axis (default).
 *  - `'end'`: scroll to the far edge (bottom for `'y'`, right for `'x'`).
 *  - `'top'`: scroll to the origin (top for `'y'`, left for `'x'`).
 *  - `string`: a Playwright-compatible selector — scroll until in view.
 *  - `Locator`: same, but you already have a Locator handle.
 *  - `{ by: number }`: relative pixel delta (negative = up / left).
 *  - `{ to: number }`: absolute scroll position on the chosen axis.
 */
export type ScrollTarget =
  | 'natural'
  | 'end'
  | 'top'
  | string
  | Locator
  | { readonly by: number }
  | { readonly to: number };

export interface ScrollOptions {
  /**
   * Force an overshoot + correction even if the personality wouldn't choose
   * one. Useful when you want the humanization signal regardless of
   * personality (e.g. demos).
   */
  readonly overshoot?: boolean;
  /**
   * Disable mid-scroll micro-pauses. Defaults to `true` (pauses enabled).
   * Set `false` for the smoothest possible motion.
   */
  readonly withPauses?: boolean;
  /**
   * For element targets only: where to align the element along the chosen
   * axis when the scroll ends. Mirrors `scrollIntoView({ block })`.
   * Defaults to `'start'`.
   *
   * - `'start'`: element's leading edge aligns with the viewport's leading
   *    edge (top for `axis: 'y'`, left for `axis: 'x'`)
   * - `'center'`: element centers in the viewport
   * - `'end'`: element's trailing edge aligns with the viewport's trailing
   *    edge (bottom for `'y'`, right for `'x'`)
   * - `'nearest'`: do the minimum scroll — stay put if the element is
   *    already fully visible, otherwise scroll to the closest edge
   */
  readonly block?: 'start' | 'center' | 'end' | 'nearest';
  /**
   * Scroll inside a scrollable container instead of the page. Accepts a
   * Playwright-compatible selector or a built `Locator`. Every scroll
   * semantic (`'natural'`, `'top'`, `'end'`, `{ by }`, `{ to }`, element
   * targets, `block` alignment) applies relative to the container.
   *
   * A selector target means what it means on the page, and only counts inside
   * the container: it can start at the container or above it, and does not have
   * to be unique on the page. A `Locator` target is used as it is, and has to
   * resolve to an element inside the container.
   *
   * In humanized speed modes, the cursor walks to the center of the
   * container so the visible cursor reads as "human hand on the wheel"
   * (when paired with `installMouseHelper`), and each planned segment
   * advances the container's own scroll position. That is more reliable
   * than dispatching wheel events into nested overflow containers —
   * Playwright's synthetic wheel events don't always route past the cursor
   * element. In `'instant'` mode, the container's scroll position is set
   * with a single `scrollTo` call.
   *
   * Common use: chat threads, modal bodies, infinite-scroll feeds, any
   * `<div style="overflow-y: auto">` that owns its own scrollbar.
   */
  readonly within?: string | Locator;
  /**
   * Which axis to scroll along. Defaults to `'y'` (vertical).
   *
   * Set `'x'` for horizontal scrolling — carousels, kanban boards,
   * sideways galleries. Every target shape still works: `'natural'`
   * scrolls one viewport-width right, `'top'` jumps to scrollLeft 0,
   * `'end'` to (scrollWidth - clientWidth), `{ by }` / `{ to }` apply to
   * the X-axis, and element targets scroll until the element is visible
   * horizontally.
   */
  readonly axis?: 'x' | 'y';
}

/** Outcome of a scroll, returned to the caller for observability. */
export interface ScrollResult {
  /** Starting scroll position along the chosen axis (scrollY or scrollX). */
  readonly from: number;
  /**
   * Scroll position the surface ended at, along the chosen axis. Read back
   * from the page, so a scroll that something cut short (a snap point, an edge
   * that moved) says so here.
   */
  readonly to: number;
  /** Signed pixel distance (`to - from`). */
  readonly distance: number;
  /** Total elapsed dwell + motion time in ms. Zero in `speed: 'instant'`. */
  readonly durationMs: number;
}

/**
 * Generic axis description — the planner doesn't care whether it's driving
 * `window.scrollY` or an element's `scrollTop`. Both look like the same
 * 1-D problem: a current position, a viewport length, and a max scrollable
 * extent.
 */
interface ScrollGeometry {
  /** Current scroll position. */
  readonly current: number;
  /** Visible length (viewport height for window, clientHeight for container). */
  readonly viewport: number;
  /** Total scrollable extent (docHeight for window, scrollHeight for container). */
  readonly total: number;
  /**
   * Its content starts at the far edge and overflows backwards, as in a chat
   * thread laid out with `column-reverse`: positions go from 0 down to minus
   * the range.
   */
  readonly isReversed?: boolean;
  /**
   * For the page: it is not the window that scrolls but `<body>`, inside of an
   * `<html>` that does not.
   */
  readonly isInBody?: boolean;
  /**
   * For the page: it does not scroll for whoever is using it, as when a dialog
   * is open (`overflow: hidden`). A script still could, and does not.
   */
  readonly isLocked?: boolean;
}

/**
 * Where a scroll is headed, and what that position still means if the page
 * changes size on the way — see {@link settle}.
 *
 *  - `'position'`: a place on the surface (`{ to }`, `'top'`).
 *  - `'distance'`: a stretch to travel (`{ by }`, `'natural'`, `'end'`).
 *  - `'element'`: wherever that element is by then.
 */
interface Destination {
  readonly position: number;
  readonly kind: 'position' | 'distance' | 'element';
}

/** The surface being scrolled. */
interface Surface {
  readonly page: Page;
  /** The element that holds the scroll position, or `null` when the window does. */
  readonly container: Locator | null;
  /** It is the page, wherever that keeps its position, and not part of it. */
  readonly isPage: boolean;
  readonly axis: 'x' | 'y';
}

/**
 * Executes a humanized scroll on either the page or a scrollable container,
 * along the chosen axis.
 *
 * Flow:
 *  1. Resolve the scope: page (default) or a container if `within` is set.
 *  2. Read current position + viewport + total geometry for the chosen axis.
 *  3. Resolve target → final position on that axis. A target that is missing,
 *     or matches several elements, fails here with Playwright's own error.
 *  4. Plan segments via `planScroll`, inside the range the surface has.
 *  5. Walk the segments — for page scrolls, dispatch `page.mouse.wheel`
 *     events on the chosen axis. For containers, walk the cursor over (so an
 *     `installMouseHelper` overlay reads as "hand on the wheel") and advance
 *     the element's scroll position directly: wheel events don't always route
 *     into nested overflow containers.
 *  6. Read where that ended, and make up whatever is missing — {@link settle}.
 *
 * On a touch pointer (`ctx.touch`) steps 4–6 are a swipe instead: there is
 * no wheel on a phone. See {@link scrollByTouch}.
 *
 * In `speed: 'instant'`, all humanization is bypassed: the position is set
 * with one `scrollTo(...)`, leaving the other axis where it is.
 */
export async function executeScroll(
  target: ScrollTarget | undefined,
  ctx: ScrollContext,
  options: ScrollOptions = {},
): Promise<ScrollResult> {
  const { personality, rng, speed } = ctx;
  refuseNonNumbers(target);
  const container = resolveWithin(options.within, ctx);
  let surface: Surface = {
    page: ctx.page,
    container,
    isPage: container === null,
    axis: options.axis ?? 'y',
  };

  let geom = await readGeometry(surface);
  if (geom.isInBody) {
    surface = { ...surface, container: ctx.page.locator('body') };
    geom = await readGeometry(surface);
  }
  const from = geom.current;
  const destination = await resolveTarget(target, surface, geom, options.block);
  const to = destination.position;
  if (to === from) return { from, to, distance: 0, durationMs: 0 };

  if (speed === 'instant') {
    if (geom.isLocked) return { from, to: from, distance: 0, durationMs: 0 };
    const landed = await setPosition(surface, to);
    return { from, to: landed, distance: landed - from, durationMs: 0 };
  }

  if (ctx.touch) {
    const startedAt = Date.now();
    if (await scrollByTouch(ctx, ctx.touch, surface, { to, geom, options })) {
      const landed = (await readGeometry(surface)).current;
      return { from, to: landed, distance: landed - from, durationMs: Date.now() - startedAt };
    }
  }

  const segments = planScroll(from, to, personality.scroll, rng, {
    forceOvershoot: options.overshoot,
    withPauses: options.withPauses,
    personalitySpeed: personality.speed,
    speedFactor: speedModeFactor(speed),
    bounds: scrollRange(geom),
  });

  if (container && !ctx.touch) await walkCursorOver(container, ctx);

  const startedAt = Date.now();
  await walkSegments(surface, segments, ctx, geom.isLocked);
  const landed = await settle(surface, destination, geom, ctx, async (now) => {
    const again = await resolveTarget(target, surface, now, options.block);
    return again.position;
  });
  return { from, to: landed, distance: landed - from, durationMs: Date.now() - startedAt };
}

/**
 * Scrolls the way a finger does, and says whether it did. Where the browser
 * can dispatch a real touch drag (Chromium), the page or container is swiped:
 * finger down, drag, lift, as many strokes as it takes, reading the position
 * back after each. The page's touch handlers run and the browser does the
 * scrolling.
 *
 * Elsewhere there is no touch gesture to dispatch, and a wheel is not a
 * substitute — a phone has none, and mobile WebKit refuses wheel input
 * outright. The caller steps the scroll position directly instead, on the
 * planned cadence: the page ends in the right place and sees `scroll` events,
 * and no input event that a touch screen could not have produced.
 */
async function scrollByTouch(
  ctx: ScrollContext,
  touch: NonNullable<ScrollContext['touch']>,
  surface: Surface,
  scroll: {
    readonly to: number;
    readonly geom: ScrollGeometry;
    readonly options: ScrollOptions;
  },
): Promise<boolean> {
  const gestures = await touch.gestures();
  const area = gestures ? await visibleArea(surface) : null;
  if (!gestures || !area) return false;
  // A swipe counts from the edge the surface starts at.
  const { min, max } = scrollRange(scroll.geom);
  return swipeScroll({
    gestures,
    area,
    axis: surface.axis,
    turns: turnsFor(surface),
    readPosition: async () => (await readGeometry(surface)).current - min,
    to: scroll.to - min,
    max: max - min,
    personality: ctx.personality,
    rng: ctx.rng,
    speed: ctx.speed,
    overshoot: scroll.options.overshoot,
    withPauses: scroll.options.withPauses,
  });
}

/**
 * The part of the surface that is on screen: the whole viewport for a page
 * scroll, or the visible part of a container. In CSS pixels of the viewport
 * as the page sees it (`innerWidth` × `innerHeight`), which is what touch
 * coordinates are measured in — on a zoomed-out mobile page that is larger
 * than the device viewport Playwright reports.
 */
async function visibleArea({
  page,
  container,
}: Pick<Surface, 'page' | 'container'>): Promise<SwipeArea | null> {
  const viewport = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  if (!container) return { x: 0, y: 0, ...viewport };
  const box = await container.boundingBox();
  if (!box) return null;
  const left = Math.max(0, box.x);
  const top = Math.max(0, box.y);
  const right = Math.min(viewport.width, box.x + box.width);
  const bottom = Math.min(viewport.height, box.y + box.height);
  if (right <= left || bottom <= top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Walks the cursor to the middle of what can be seen of a container, the way
 * a hand goes to the list it is about to scroll. Drawn from the side stream:
 * the scroll itself makes the draws it always made.
 */
async function walkCursorOver(container: Locator, ctx: ScrollContext): Promise<void> {
  const area = await visibleArea({ page: ctx.page, container });
  if (!area) return;
  const middle = { x: area.x + area.width / 2, y: area.y + area.height / 2 };
  const at = ctx.getMousePosition();
  if (Math.hypot(middle.x - at.x, middle.y - at.y) < 1) return;
  await walkCursorTo(middle, ctx, ctx.sideRng);
  ctx.setMousePosition(middle);
}

/** Coerces the `within` option into a Locator (or null when unset). */
function resolveWithin(within: ScrollOptions['within'], ctx: ScrollContext): Locator | null {
  if (!within) return null;
  return typeof within === 'string' ? ctx.page.locator(within) : within;
}

/** Reads the surface's current scroll geometry. A missing container throws. */
async function readGeometry({ page, container, axis }: Surface): Promise<ScrollGeometry> {
  if (container) {
    return container.evaluate((el, a) => {
      const style = getComputedStyle(el);
      const isFlex = /flex/.test(style.display);
      return a === 'x'
        ? {
            current: el.scrollLeft,
            viewport: el.clientWidth,
            total: el.scrollWidth,
            // Two of these undo each other.
            isReversed:
              (style.direction === 'rtl') !== (isFlex && style.flexDirection === 'row-reverse'),
          }
        : {
            current: el.scrollTop,
            viewport: el.clientHeight,
            total: el.scrollHeight,
            isReversed: isFlex && style.flexDirection === 'column-reverse',
          };
    }, axis);
  }
  return page.evaluate((a) => {
    const root = document.documentElement;
    const { body } = document;
    const geometry =
      a === 'x'
        ? {
            current: window.scrollX,
            viewport: window.innerWidth,
            total: Math.max(root.scrollWidth, body?.scrollWidth ?? 0),
          }
        : {
            current: window.scrollY,
            viewport: window.innerHeight,
            total: Math.max(root.scrollHeight, body?.scrollHeight ?? 0),
          };
    if (!body) return geometry;

    const overflowOf = (el: Element) => {
      const style = getComputedStyle(el);
      return a === 'x' ? style.overflowX : style.overflowY;
    };
    // The window does what `<html>` says, or `<body>` when `<html>` says
    // nothing. Only when both do is `<body>` a scroller of its own.
    const isOwnScroller = overflowOf(root) !== 'visible';
    const onWindow = isOwnScroller ? overflowOf(root) : overflowOf(body);
    const isLocked = /hidden|clip/.test(onWindow);
    // Not `root.clientHeight`: without a doctype that is all of the page.
    const windowRoom =
      a === 'x' ? root.scrollWidth - window.innerWidth : root.scrollHeight - window.innerHeight;
    const bodyRoom =
      a === 'x' ? body.scrollWidth - body.clientWidth : body.scrollHeight - body.clientHeight;
    const isInBody =
      isOwnScroller &&
      (isLocked || windowRoom <= 0) &&
      bodyRoom > 0 &&
      /auto|scroll|overlay/.test(overflowOf(body));
    return {
      ...geometry,
      isInBody,
      isLocked,
      isReversed: a === 'x' && getComputedStyle(body).direction === 'rtl',
    };
  }, axis);
}

/** The positions the surface can be scrolled to. */
function scrollRange(geom: ScrollGeometry): { min: number; max: number } {
  const range = Math.max(0, geom.total - geom.viewport);
  return geom.isReversed ? { min: -range, max: 0 } : { min: 0, max: range };
}

/**
 * Fails on a distance or position that is not a number. They come out of a
 * calculation on something that was not on the page, and the browser takes them
 * for a 0: the scroll would go to the top, or nowhere, and report success.
 * `Infinity` is a number, and goes as far as there is.
 */
function refuseNonNumbers(target: ScrollTarget | undefined): void {
  if (typeof target !== 'object') return;
  for (const option of ['by', 'to'] as const) {
    if (!(option in target)) continue;
    const value = (target as Record<string, unknown>)[option];
    if (typeof value === 'number' && !Number.isNaN(value)) continue;
    throw new Error(`Cannot scroll: \`${option}\` has to be a number of pixels, not ${value}.`);
  }
}

/**
 * Resolves a `ScrollTarget` to a position the surface can reach on its axis.
 */
async function resolveTarget(
  target: ScrollTarget | undefined,
  surface: Surface,
  geom: ScrollGeometry,
  block: ScrollOptions['block'] = 'start',
): Promise<Destination> {
  const { min, max } = scrollRange(geom);
  const at = (position: number, kind: Destination['kind']): Destination => ({
    position: Math.max(min, Math.min(max, position)),
    kind,
  });
  if (target === undefined || target === 'natural') {
    return at(geom.current + geom.viewport, 'distance');
  }
  if (target === 'end') return at(max, 'distance');
  if (target === 'top') return at(min, 'position');
  if (typeof target === 'object' && 'by' in target) return at(geom.current + target.by, 'distance');
  if (typeof target === 'object' && 'to' in target) return at(target.to, 'position');

  const { container, axis } = surface;
  const element = typeof target === 'string' ? await locateTarget(target, surface) : target;
  const span = container
    ? await measureInContainer(element, container, axis)
    : await measureInWindow(element, axis);
  // Attached but not rendered: there is nowhere to go, and nothing is wrong.
  if (!span) return at(geom.current, 'element');
  return at(geom.current + alignSpan(span, geom.viewport, block), 'element');
}

/**
 * The element a selector stands for. Inside a container it still means what it
 * means on the page, narrowed down to what the container holds. Looking it up
 * from the container instead would lose every selector that starts at the
 * container or above it, which is what recorders and developer tools give.
 */
async function locateTarget(
  selector: string,
  { page, container, isPage }: Surface,
): Promise<Locator> {
  if (!container || isPage) return page.locator(selector);
  // A container in a frame is out of reach of a selector for the page.
  const handle = await container.elementHandle();
  const frame = await handle?.ownerFrame();
  await handle?.dispose();
  return frame === page.mainFrame()
    ? page.locator(selector).and(container.locator('*'))
    : container.locator(selector);
}

/** An element's extent along the axis, from the leading edge of the visible area. */
interface Span {
  readonly start: number;
  readonly length: number;
}

/** How far to scroll so that `span` sits in the visible area the way `block` asks. */
function alignSpan(
  { start, length }: Span,
  viewport: number,
  block: NonNullable<ScrollOptions['block']>,
): number {
  const toEnd = start + length - viewport;
  if (block === 'start') return start;
  if (block === 'end') return toEnd;
  if (block === 'center') return start - (viewport - length) / 2;
  // 'nearest'
  if (start >= 0 && toEnd <= 0) return 0;
  return start < 0 ? start : toEnd;
}

/** Measures an element against the viewport. `null` when it has no box. */
async function measureInWindow(element: Locator, axis: 'x' | 'y'): Promise<Span | null> {
  const box = await element.boundingBox();
  if (!box) return null;
  return axis === 'x' ? { start: box.x, length: box.width } : { start: box.y, length: box.height };
}

/**
 * Measures an element against the container it scrolls in: from the inside of
 * the container's border, which is where its content starts. `null` when the
 * element has no box. Both are measured in one step, so nothing can move in
 * between.
 */
async function measureInContainer(
  element: Locator,
  container: Locator,
  axis: 'x' | 'y',
): Promise<Span | null> {
  const handle = await element.elementHandle();
  try {
    const measured = await container.evaluate(
      (root, args) => {
        const el = args.handle as Element;
        // Up through what is rendered around the element, shadow roots and
        // slots included, which `contains()` does not see across.
        let node: Node | null = el;
        while (node && node !== root) {
          node =
            (node as Element).assignedSlot ?? node.parentNode ?? (node as ShadowRoot).host ?? null;
        }
        if (!node) return 'outside' as const;
        if (el.getClientRects().length === 0) return null;
        const outer = root.getBoundingClientRect();
        const inner = el.getBoundingClientRect();
        return args.axis === 'x'
          ? { start: inner.left - outer.left - root.clientLeft, length: inner.width }
          : { start: inner.top - outer.top - root.clientTop, length: inner.height };
      },
      { handle, axis },
    );
    if (measured === 'outside') {
      throw new Error(
        `Cannot scroll: ${element} is not inside ${container}, so scrolling that container ` +
          'cannot bring it into view.',
      );
    }
    return measured;
  } finally {
    await handle?.dispose();
  }
}

/**
 * Walks the planned segments. For page scrolls, dispatches wheel events
 * on the chosen axis — real wheel events trigger every page-level wheel
 * handler, which is part of HumanJS's "dispatch what a human dispatches"
 * promise.
 *
 * The scroll position is stepped directly instead, on the same cadence, when
 * a wheel would not get there: for a container, on a touch pointer (which has
 * no wheel to turn), and for a page whose cursor is resting on something that
 * would scroll in its place. The brand promise stays intact because the
 * planner still owns the bell-curve cadence, mid-scroll pauses, and overshoot.
 * A page that is locked is not stepped. It still gets the wheel: one that
 * scrolls by its own means, a section at a time, listens to that.
 *
 * Steps are whole pixels, with the fraction carried to the next one: the
 * browser drops fractions of a pixel from every step, and dozens of steps
 * would add up to a scroll that ends several pixels short.
 */
async function walkSegments(
  surface: Surface,
  segments: readonly ScrollSegment[],
  ctx: ScrollContext,
  isLocked = false,
): Promise<void> {
  const { page, axis } = surface;
  const hasWheel = surface.isPage && !ctx.touch;
  const step = async (delta: number) => {
    if (!isLocked) await moveBy(surface, delta);
  };
  let planned = 0;
  let sent = 0;
  // Whether something else would take the next turn. Asked for every one,
  // because the page is moving and the cursor is not: a list further down can
  // arrive under it at any step. The question goes out along with the turn
  // before, so it costs no time.
  let isTaken: boolean | undefined;
  await followPlan(surface, segments, async (distance, hasPaused) => {
    // After a pause an overshoot turns back, and other things lie ahead.
    if (hasPaused) isTaken = undefined;
    planned += distance;
    const delta = Math.round(planned) - sent;
    if (delta === 0) return false;
    sent += delta;

    if (!hasWheel) {
      await step(delta);
      return false;
    }
    isTaken ??= await wheelWouldBeTaken(ctx, axis, delta);
    const hasTurned = !isTaken;
    const turn = isTaken
      ? step(delta)
      : page.mouse.wheel(axis === 'x' ? delta : 0, axis === 'y' ? delta : 0);
    [isTaken] = await Promise.all([wheelWouldBeTaken(ctx, axis, delta), turn]);
    return hasTurned && !isLocked;
  });
}

/**
 * Goes through a plan on the clock. `move` gets the distance to cover, and
 * whether there was a pause before it, and says whether the page has yet to act
 * on what it did.
 *
 * While pictures are taken of the page the two take turns, see {@link Turns}.
 * A picture lasts longer than the time between two segments, so the ones that
 * fell due in the meantime are covered in one go: the scroll takes no longer
 * than it would have, in fewer steps.
 */
async function followPlan(
  surface: Surface,
  segments: readonly ScrollSegment[],
  move: (distance: number, hasPaused: boolean) => Promise<boolean>,
): Promise<void> {
  const turns = turnsFor(surface);
  if (!turns) {
    const pace = createPacer();
    for (const { delta, delayBeforeMs } of segments) {
      await pace(delayBeforeMs);
      await move(delta, delta === 0);
    }
    return;
  }

  const pace = createPacer(MAX_ARRIVAL_MS);
  const ahead = [...segments];
  while (ahead[0]) {
    await pace(ahead[0].delayBeforeMs);
    await turns.step(async () => {
      let distance = 0;
      let hasPaused = false;
      do {
        const { delta = 0 } = ahead.shift() ?? {};
        distance += delta;
        hasPaused ||= delta === 0;
      } while (ahead[0] && pace.isDue(ahead[0].delayBeforeMs));
      return move(distance, hasPaused);
    });
  }
}

/**
 * The turns to take with the pictures of a recording. None for a container:
 * it scrolls inside of a page that stays where it is, and so do the pictures.
 */
function turnsFor({ page, container }: Surface): Turns | undefined {
  return container ? undefined : turnsOf(page);
}

/**
 * Whether something other than the page would take a wheel turn of `delta` for
 * itself: a list or panel with its own scrollbar, or an embedded document,
 * that the cursor is resting on.
 *
 * Looks a few turns ahead too: at what the ones that have not reached the
 * screen yet, and the one being asked about, bring under the cursor.
 */
async function wheelWouldBeTaken(
  ctx: ScrollContext,
  axis: 'x' | 'y',
  delta: number,
): Promise<boolean> {
  return ctx.page.evaluate(
    ({ x, y, axis, delta }) => {
      const scrollerAt = (px: number, py: number): boolean => {
        let at = document.elementFromPoint(px, py);
        while (at?.shadowRoot) {
          const inner = at.shadowRoot.elementFromPoint(px, py);
          if (!inner || inner === at) break;
          at = inner;
        }
        let node: Node | null = at;
        while (node && node !== document.body && node !== document.documentElement) {
          if (node instanceof Element) {
            if (/^i?frame$/i.test(node.tagName)) return true;
            const style = getComputedStyle(node);
            const overflow = axis === 'x' ? style.overflowX : style.overflowY;
            const room =
              axis === 'x'
                ? node.scrollWidth - node.clientWidth
                : node.scrollHeight - node.clientHeight;
            if (room > 0 && /auto|scroll|overlay/.test(overflow)) return true;
          }
          node =
            (node as Element).assignedSlot ?? node.parentNode ?? (node as ShadowRoot).host ?? null;
        }
        return false;
      };
      return [0, delta, 2 * delta, 3 * delta].some((ahead) =>
        axis === 'x' ? scrollerAt(x + ahead, y) : scrollerAt(x, y + ahead),
      );
    },
    { ...ctx.getMousePosition(), axis, delta },
  );
}

/** Closer than this is there: positions are fractional on high-density screens. */
const POSITION_TOLERANCE_PX = 1;

/** A page counts as at rest once its position has held for this many reads. */
const STILL_READS = 5;
const STILL_POLL_MS = 16;
/** Stop waiting for a page that never settles (an animation, a ticker). */
const MAX_SETTLE_MS = 1500;

/**
 * Looks at where a scroll ended and puts right whatever is missing. Returns
 * the position the surface is left at.
 *
 * Input can fall short of the plan without failing: a wheel handler keeps
 * some of it, a snap point pulls the position back, another scroller takes a
 * turn. What is left is made up by stepping the position, without drawing any
 * randomness — how much is missing depends on the page, and must not decide
 * what the rest of a seeded session does.
 *
 * A page that changed size on the way is a different matter: images loaded
 * above, a feed added rows, and the browser moved the position to keep what is
 * on screen in place. A number worked out before that no longer points at the
 * same content. An element is measured again; a distance has been travelled
 * and is left alone, so a feed that grows is not chased; a position is still
 * the position that was asked for.
 *
 * Nothing is made up on a page that is locked. Whoever is using it is not
 * getting any further either.
 */
async function settle(
  surface: Surface,
  destination: Destination,
  before: ScrollGeometry,
  ctx: ScrollContext,
  measureAgain: (now: ScrollGeometry) => Promise<number>,
): Promise<number> {
  let now = await readGeometry(surface);
  let goal = destination.position;
  const isThere = () => Math.abs(now.current - goal) < POSITION_TOLERANCE_PX;

  // The last of the wheel may still be on its way to the screen, or animating.
  let still = 1;
  for (let waited = 0; still < STILL_READS && waited < MAX_SETTLE_MS; waited += STILL_POLL_MS) {
    if (now.total === before.total && isThere()) return now.current;
    await sleep(STILL_POLL_MS);
    const last = now.current;
    now = await readGeometry(surface);
    still = Math.abs(now.current - last) < 0.5 ? still + 1 : 1;
  }

  if (now.isLocked) return now.current;
  if (now.total !== before.total) {
    if (destination.kind === 'distance') return now.current;
    if (destination.kind === 'element') goal = await measureAgain(now);
  }
  if (isThere()) return now.current;

  const steady = { ...ctx.personality.scroll, segmentDelayJitter: 0 };
  const steps = planScroll(now.current, goal, steady, ctx.rng, {
    forceOvershoot: false,
    withPauses: false,
    personalitySpeed: ctx.personality.speed,
    speedFactor: speedModeFactor(ctx.speed),
  });
  await followPlan(surface, steps, async (distance) => {
    await moveBy(surface, distance);
    return false;
  });
  return setPosition(surface, goal);
}

/**
 * Steps the scroll position by `delta`. `'instant'` because a surface with
 * `scroll-behavior: smooth` would otherwise turn each small step into an
 * animation of its own, and the next step would start from wherever that one
 * had got to.
 */
async function moveBy({ page, container, axis }: Surface, delta: number): Promise<void> {
  if (container) {
    await container.evaluate(
      (el, args) => {
        // Reading the position and setting it works in flex and grid layouts
        // where `scrollBy()` has been seen to do nothing.
        el.scrollTo(
          args.axis === 'x'
            ? { left: el.scrollLeft + args.delta, behavior: 'instant' }
            : { top: el.scrollTop + args.delta, behavior: 'instant' },
        );
      },
      { axis, delta },
    );
    return;
  }
  await page.evaluate(
    (args) => {
      const by = args.axis === 'x' ? { left: args.delta } : { top: args.delta };
      window.scrollBy({ ...by, behavior: 'instant' });
    },
    { axis, delta },
  );
}

/** Puts the surface at `pos` in one go, and returns the position it took. */
async function setPosition(surface: Surface, pos: number): Promise<number> {
  const turns = turnsFor(surface);
  if (!turns) return jumpTo(surface, pos);
  let landed = pos;
  await turns.step(async () => {
    landed = await jumpTo(surface, pos);
    return false;
  });
  return landed;
}

async function jumpTo({ page, container, axis }: Surface, pos: number): Promise<number> {
  if (container) {
    return container.evaluate(
      (el, args) => {
        const to = args.axis === 'x' ? { left: args.pos } : { top: args.pos };
        el.scrollTo({ ...to, behavior: 'instant' });
        return args.axis === 'x' ? el.scrollLeft : el.scrollTop;
      },
      { axis, pos },
    );
  }
  return page.evaluate(
    (args) => {
      const to = args.axis === 'x' ? { left: args.pos } : { top: args.pos };
      window.scrollTo({ ...to, behavior: 'instant' });
      return args.axis === 'x' ? window.scrollX : window.scrollY;
    },
    { axis, pos },
  );
}
