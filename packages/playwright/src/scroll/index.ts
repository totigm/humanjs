import { type Personality, planScroll, type Rng, type ScrollSegment } from '@humanjs/core';
import type { Locator, Page } from 'playwright';
import type { Speed } from '../index';
import { sleep, speedModeFactor } from '../internal/timing';
import type { TouchGestures } from '../touch/gestures';
import { type SwipeArea, swipeScroll } from '../touch/swipe';

/** Runtime dependencies for a humanized scroll. */
export interface ScrollContext {
  readonly page: Page;
  readonly personality: Personality;
  readonly rng: Rng;
  readonly speed: Speed;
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
   * In humanized speed modes, the cursor parks over the container's
   * center so the visible cursor reads as "human hand on the wheel"
   * (when paired with `installMouseHelper`), and each planned segment
   * advances the container's `scrollLeft` / `scrollTop` directly. Direct
   * property assignment is more reliable than dispatching wheel events
   * into nested overflow containers — Playwright's synthetic wheel
   * events don't always route past the cursor element. In `'instant'`
   * mode, the container's scroll position is set with a single
   * `scrollTo` call.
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
  /** Final scroll position the scroll aimed for, along the chosen axis. */
  readonly to: number;
  /** Signed pixel distance (`to - from`). */
  readonly distance: number;
  /** Total elapsed dwell + motion time in ms. Zero in `speed: 'instant'`. */
  readonly durationMs: number;
}

/** Reserved string targets that select a behavior rather than an element. */
const RESERVED_TARGETS = new Set(['natural', 'end', 'top']);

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
   * For container scrolls: viewport-relative center coordinates the cursor
   * should park at so an `installMouseHelper` overlay reads as "human hand
   * on the wheel" during the scroll. Undefined for window scrolls (no
   * cursor parking — the page scrolls without a per-target hover).
   */
  readonly hover?: { x: number; y: number };
}

/**
 * Executes a humanized scroll on either the page or a scrollable container,
 * along the chosen axis.
 *
 * Flow:
 *  1. Resolve the scope: page (default) or a container if `within` is set.
 *  2. Read current position + viewport + total geometry for the chosen axis.
 *  3. Resolve target → final position on that axis.
 *  4. Plan segments via `planScroll`.
 *  5. Walk the segments — for page scrolls, dispatch `page.mouse.wheel`
 *     events on the chosen axis. For containers, advance the element's
 *     `scrollLeft` / `scrollTop` directly (wheel events don't always
 *     route into nested overflow containers). Containers also park the
 *     cursor at their center so an `installMouseHelper` overlay reads
 *     as "hand on the wheel."
 *
 * On a touch pointer (`ctx.touch`) steps 4–5 are a swipe instead: there is
 * no wheel on a phone. See {@link scrollByTouch}.
 *
 * In `speed: 'instant'`, all humanization is bypassed:
 *  - Page scrolls call `window.scrollTo(...)` with the new position on the
 *    chosen axis and the existing position on the other.
 *  - Container scrolls evaluate `el.scrollTo(...)` with the same shape.
 */
export async function executeScroll(
  target: ScrollTarget | undefined,
  ctx: ScrollContext,
  options: ScrollOptions = {},
): Promise<ScrollResult> {
  const { page, personality, rng, speed } = ctx;
  const speedFactor = speedModeFactor(speed);
  const axis: 'x' | 'y' = options.axis ?? 'y';

  const container = resolveWithin(options.within, ctx);
  const geom = container
    ? await readContainerGeometry(container, axis)
    : await readWindowGeometry(page, axis);
  if (!geom) {
    // Container not found / not scrollable — nothing to do.
    return { from: 0, to: 0, distance: 0, durationMs: 0 };
  }

  const from = geom.current;
  const targetPos = await resolveTarget(target, ctx, geom, container, axis, options.block);
  const to = clamp(targetPos, 0, Math.max(0, geom.total - geom.viewport));
  const distance = to - from;

  if (distance === 0) {
    return { from, to, distance: 0, durationMs: 0 };
  }

  if (speed === 'instant') {
    if (container) {
      await container.evaluate(
        (el, args) => {
          const a = args as { axis: 'x' | 'y'; pos: number };
          if (a.axis === 'x') el.scrollTo(a.pos, el.scrollTop);
          else el.scrollTo(el.scrollLeft, a.pos);
        },
        { axis, pos: to },
      );
    } else {
      await page.evaluate(
        (args) => {
          if (args.axis === 'x') window.scrollTo(args.pos, window.scrollY);
          else window.scrollTo(window.scrollX, args.pos);
        },
        { axis, pos: to },
      );
    }
    return { from, to, distance, durationMs: 0 };
  }

  if (ctx.touch) {
    const startedAt = Date.now();
    await scrollByTouch(ctx, ctx.touch, { axis, container, from, to, geom, options });
    return { from, to, distance, durationMs: Date.now() - startedAt };
  }

  const segments = planScroll(from, to, personality.scroll, rng, {
    forceOvershoot: options.overshoot,
    withPauses: options.withPauses,
    personalitySpeed: personality.speed,
    speedFactor,
  });

  // For container scrolls, park the cursor over the container so the
  // visible cursor (when `installMouseHelper` is in use) reads as "human
  // hand on the wheel." Actual scrolling goes through direct
  // `scrollLeft` / `scrollTop` assignment in `walkSegments` — Playwright's
  // synthetic wheel events don't reliably route into nested overflow
  // containers.
  if (container && geom.hover) {
    await page.mouse.move(geom.hover.x, geom.hover.y);
  }

  const startedAt = Date.now();
  await walkSegments(page, segments, axis, container, 'wheel');
  const durationMs = Date.now() - startedAt;

  return { from, to, distance, durationMs };
}

/**
 * Scrolls the way a finger does. Where the browser can dispatch a real touch
 * drag (Chromium), the page or container is swiped: finger down, drag, lift,
 * as many strokes as it takes, reading the position back after each. The
 * page's touch handlers run and the browser does the scrolling.
 *
 * Elsewhere there is no touch gesture to dispatch, and a wheel is not a
 * substitute — a phone has none, and mobile WebKit refuses wheel input
 * outright. The scroll position is stepped directly instead, on the planned
 * cadence: the page ends in the right place and sees `scroll` events, and no
 * input event that a touch screen could not have produced.
 */
async function scrollByTouch(
  ctx: ScrollContext,
  touch: NonNullable<ScrollContext['touch']>,
  scroll: {
    readonly axis: 'x' | 'y';
    readonly container: Locator | null;
    readonly from: number;
    readonly to: number;
    readonly geom: ScrollGeometry;
    readonly options: ScrollOptions;
  },
): Promise<void> {
  const { page, personality, rng, speed } = ctx;
  const { axis, container, from, to, geom, options } = scroll;

  const gestures = await touch.gestures();
  const area = gestures ? await readSwipeArea(page, container) : null;
  if (gestures && area) {
    const swiped = await swipeScroll({
      gestures,
      area,
      axis,
      readPosition: () => readPosition(page, container, axis),
      to,
      max: Math.max(0, geom.total - geom.viewport),
      personality,
      rng,
      speed,
      overshoot: options.overshoot,
      withPauses: options.withPauses,
    });
    if (swiped) return;
  }

  const segments = planScroll(from, to, personality.scroll, rng, {
    forceOvershoot: options.overshoot,
    withPauses: options.withPauses,
    personalitySpeed: personality.speed,
    speedFactor: speedModeFactor(speed),
  });
  await walkSegments(page, segments, axis, container, 'assign');
}

/**
 * The on-screen rectangle a swipe can happen in: the whole viewport for a
 * page scroll, or the visible part of a container. In CSS pixels of the
 * viewport as the page sees it (`innerWidth` × `innerHeight`), which is what
 * touch coordinates are measured in — on a zoomed-out mobile page that is
 * larger than the device viewport Playwright reports.
 */
async function readSwipeArea(page: Page, container: Locator | null): Promise<SwipeArea | null> {
  const viewport = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  if (!container) return { x: 0, y: 0, ...viewport };
  const box = await container.boundingBox().catch(() => null);
  if (!box) return null;
  const left = Math.max(0, box.x);
  const top = Math.max(0, box.y);
  const right = Math.min(viewport.width, box.x + box.width);
  const bottom = Math.min(viewport.height, box.y + box.height);
  if (right <= left || bottom <= top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Reads the live scroll position of the page or a container on one axis. */
async function readPosition(
  page: Page,
  container: Locator | null,
  axis: 'x' | 'y',
): Promise<number> {
  if (container) {
    return container.evaluate((el, a) => (a === 'x' ? el.scrollLeft : el.scrollTop), axis);
  }
  return page.evaluate((a) => (a === 'x' ? window.scrollX : window.scrollY), axis);
}

/** Coerces the `within` option into a Locator (or null when unset). */
function resolveWithin(within: ScrollOptions['within'], ctx: ScrollContext): Locator | null {
  if (!within) return null;
  return typeof within === 'string' ? ctx.page.locator(within) : within;
}

/** Reads the page's current scroll geometry for the chosen axis. */
async function readWindowGeometry(page: Page, axis: 'x' | 'y'): Promise<ScrollGeometry> {
  const g = await page.evaluate((a: 'x' | 'y') => {
    if (a === 'x') {
      return {
        current: window.scrollX,
        viewport: window.innerWidth,
        total: Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth ?? 0),
      };
    }
    return {
      current: window.scrollY,
      viewport: window.innerHeight,
      total: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0),
    };
  }, axis);
  return { current: g.current, viewport: g.viewport, total: g.total };
}

/**
 * Reads container scroll geometry for the chosen axis plus the center of
 * its viewport-relative bounding box (for cursor parking). Returns `null`
 * if the element resolves to nothing.
 */
async function readContainerGeometry(
  container: Locator,
  axis: 'x' | 'y',
): Promise<ScrollGeometry | null> {
  return container
    .evaluate((el, a: 'x' | 'y') => {
      const rect = el.getBoundingClientRect();
      const isX = a === 'x';
      return {
        current: isX ? el.scrollLeft : el.scrollTop,
        viewport: isX ? el.clientWidth : el.clientHeight,
        total: isX ? el.scrollWidth : el.scrollHeight,
        hover: {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        },
      } as const;
    }, axis)
    .catch(() => null);
}

/**
 * Resolves a `ScrollTarget` to an absolute scroll position on the active
 * axis (window scroll or container scroll, vertical or horizontal).
 */
async function resolveTarget(
  target: ScrollTarget | undefined,
  ctx: ScrollContext,
  geom: ScrollGeometry,
  container: Locator | null,
  axis: 'x' | 'y',
  block: 'start' | 'center' | 'end' | 'nearest' = 'start',
): Promise<number> {
  if (target === undefined || target === 'natural') return geom.current + geom.viewport;
  if (target === 'end') return geom.total;
  if (target === 'top') return 0;
  if (typeof target === 'object' && 'by' in target) return geom.current + target.by;
  if (typeof target === 'object' && 'to' in target) return target.to;

  // Element target — selector string or Locator.
  const elementLocator =
    typeof target === 'string' && !RESERVED_TARGETS.has(target)
      ? ctx.page.locator(target)
      : typeof target === 'string'
        ? null
        : target;
  if (!elementLocator) return geom.current + geom.viewport;

  return container
    ? resolveElementWithinContainer(elementLocator, container, geom, axis, block)
    : resolveElementInWindow(elementLocator, geom, axis, block);
}

/**
 * Computes the scroll position needed to align a window-level element per
 * `block` along the chosen axis. `rect.x` / `rect.y` are viewport-relative;
 * absolute position is `geom.current + rect.{axis}`.
 */
async function resolveElementInWindow(
  elementLocator: Locator,
  geom: ScrollGeometry,
  axis: 'x' | 'y',
  block: 'start' | 'center' | 'end' | 'nearest',
): Promise<number> {
  const rect = await elementLocator.boundingBox().catch(() => null);
  if (!rect) return geom.current;
  const relStart = axis === 'x' ? rect.x : rect.y;
  const length = axis === 'x' ? rect.width : rect.height;
  const absoluteStart = geom.current + relStart;
  const absoluteEnd = absoluteStart + length;
  if (block === 'start') return absoluteStart;
  if (block === 'end') return absoluteEnd - geom.viewport;
  if (block === 'nearest') {
    if (relStart >= 0 && relStart + length <= geom.viewport) return geom.current;
    if (relStart < 0) return absoluteStart;
    return absoluteEnd - geom.viewport;
  }
  return absoluteStart - (geom.viewport - length) / 2;
}

/**
 * Computes the container's `scrollTop` / `scrollLeft` needed to align an
 * element per `block` along the chosen axis. Element offset from the
 * container's content origin =
 *   `(element.rect.{axis} - container.rect.{axis}) + container.scroll{axis}`
 * regardless of whether the container is the element's positioning ancestor.
 */
async function resolveElementWithinContainer(
  elementLocator: Locator,
  container: Locator,
  geom: ScrollGeometry,
  axis: 'x' | 'y',
  block: 'start' | 'center' | 'end' | 'nearest',
): Promise<number> {
  const rects = await container
    .evaluate(
      (containerEl, args: { sel: string | null; axis: 'x' | 'y' }) => {
        const elementEl = args.sel ? document.querySelector(args.sel) : null;
        // The element may not be a child of the container — handle that too.
        const targetEl = elementEl ?? (containerEl.querySelector(':scope > *') as Element | null);
        if (!targetEl) return null;
        const cRect = containerEl.getBoundingClientRect();
        const eRect = targetEl.getBoundingClientRect();
        return args.axis === 'x'
          ? { relStart: eRect.left - cRect.left, length: eRect.width }
          : { relStart: eRect.top - cRect.top, length: eRect.height };
      },
      { sel: await locatorSelector(elementLocator), axis },
    )
    .catch(() => null);
  if (!rects) return geom.current;
  // Offset from container's content origin = (visual delta) + scroll position.
  const offsetStart = rects.relStart + geom.current;
  const offsetEnd = offsetStart + rects.length;
  if (block === 'start') return offsetStart;
  if (block === 'end') return offsetEnd - geom.viewport;
  if (block === 'nearest') {
    if (rects.relStart >= 0 && rects.relStart + rects.length <= geom.viewport) {
      return geom.current;
    }
    if (rects.relStart < 0) return offsetStart;
    return offsetEnd - geom.viewport;
  }
  return offsetStart - (geom.viewport - rects.length) / 2;
}

/**
 * Best-effort recovery of the selector string a Locator wraps. Playwright's
 * `Locator.toString()` returns something like `locator('css=#foo')` — we
 * strip the wrapper to get the inner selector. Falls back to `null` when
 * the format isn't recognized; the caller treats that as "no element."
 *
 * Fragile by design: depends on Playwright's internal `toString()` shape,
 * which isn't a stable public API. Used only when resolving element
 * targets *inside* a `within` container, since the executor needs to
 * `querySelector` from the container's perspective rather than the
 * document's. For chained Locators (e.g. `page.locator('foo').first()`)
 * the regex grabs the first quoted selector and ignores chained
 * refinements — good enough for the common case, but worth a richer
 * approach if Playwright ever changes the shape.
 */
async function locatorSelector(locator: Locator): Promise<string | null> {
  const s = locator.toString?.();
  if (typeof s !== 'string') return null;
  const match = /locator\(['"](.+?)['"]/.exec(s);
  if (!match) return null;
  const raw = match[1] ?? '';
  // Strip an "engine=" prefix when present (Playwright sometimes prepends one).
  const eq = raw.indexOf('=');
  return eq > 0 && /^[a-z]+$/.test(raw.slice(0, eq)) ? raw.slice(eq + 1) : raw;
}

/**
 * Walks the planned segments. For page scrolls, dispatches wheel events
 * on the chosen axis — real wheel events trigger every page-level wheel
 * handler, which is part of HumanJS's "dispatch what a human dispatches"
 * promise.
 *
 * For container scrolls, advances `scrollLeft` / `scrollTop` directly via
 * `container.evaluate`. Playwright's `page.mouse.wheel` doesn't reliably
 * route into nested overflow containers (the event hits the element under
 * the cursor but may scroll a parent or no element instead). Direct
 * property assignment is deterministic — it always scrolls the target —
 * and the brand promise stays intact because the planner still owns the
 * bell-curve cadence, mid-scroll pauses, and overshoot.
 *
 * `pageInput: 'assign'` steps the page's own scroll position the same way
 * instead of dispatching wheel events — for touch pointers, which have no
 * wheel to turn.
 */
async function walkSegments(
  page: Page,
  segments: readonly ScrollSegment[],
  axis: 'x' | 'y',
  container: Locator | null,
  pageInput: 'wheel' | 'assign',
): Promise<void> {
  for (const segment of segments) {
    if (segment.delayBeforeMs > 0) await sleep(segment.delayBeforeMs);
    if (segment.delta === 0) continue;
    if (container) {
      await container.evaluate(
        (el, args) => {
          const a = args as { axis: 'x' | 'y'; delta: number };
          // Direct property assignment is more reliable than `scrollBy()`
          // — some flex/grid layouts have edge cases where scrollBy
          // becomes a no-op despite the element being scrollable.
          if (a.axis === 'x') el.scrollLeft += a.delta;
          else el.scrollTop += a.delta;
        },
        { axis, delta: segment.delta },
      );
    } else if (pageInput === 'assign') {
      await page.evaluate(
        (args) => {
          // 'instant' so a page with `scroll-behavior: smooth` does not turn
          // each small step into its own animation.
          const by = args.axis === 'x' ? { left: args.delta } : { top: args.delta };
          window.scrollBy({ ...by, behavior: 'instant' });
        },
        { axis, delta: segment.delta },
      );
    } else if (axis === 'x') {
      await page.mouse.wheel(segment.delta, 0);
    } else {
      await page.mouse.wheel(0, segment.delta);
    }
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
