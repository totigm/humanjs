import type { Point, Rng, TargetShift } from '@humanjs/core';
import type { Locator, Page } from 'playwright';
import { type CursorContext, walkCursorTo } from '../internal/mouse-walk';
import { computeDwellTime, sleep } from '../internal/timing';
import { executeScroll } from '../scroll';
import type { TouchGestures } from '../touch/gestures';

/** Runtime dependencies for a humanized mouse action. */
export interface MouseContext extends CursorContext {
  /**
   * What decides about overshoots, derived from the seed. A stream of its own,
   * so that rolling for one leaves every other draw of the session alone.
   */
  readonly overshootRng: Rng;
  /**
   * Called each time the cursor has to re-aim because its target moved
   * during the approach. Optional: the action is corrected either way, this
   * only lets the host report it.
   */
  readonly onTargetShift?: (shift: TargetShift) => void;
  /** Called with where a click landed. Optional, for the host to report too. */
  readonly onClick?: (click: ClickResult) => void;
  /**
   * Set when the session's pointer is a finger rather than a cursor. Every
   * primitive below hands over to it first thing, so the rest of this file
   * is the mouse and only the mouse.
   */
  readonly touch?: TouchPointer;
}

/**
 * The same primitives, performed by a finger on a touch screen — see
 * `../touch`. Declared here, and injected through {@link MouseContext},
 * so this module does not have to import the one that builds on it.
 */
export interface TouchPointer {
  /** Multi-step touch gestures, or `null` where the browser cannot dispatch them. */
  gestures(): Promise<TouchGestures | null>;
  click(target: MouseTarget, ctx: MouseContext, options: ClickOptions): Promise<ClickResult>;
  hover(target: Locator | string, ctx: MouseContext): Promise<HoverResult>;
  approach(target: Locator | string, ctx: MouseContext): Promise<void>;
  drag(from: MouseTarget, to: MouseTarget, ctx: MouseContext): Promise<DragResult>;
  move(target: MouseTarget, ctx: MouseContext): Promise<MoveResult>;
}

/** Anything that can resolve to a click/move point. */
export type MouseTarget = Locator | string | Point;

/** Result of a click action, returned to the caller for observability. */
export interface ClickResult {
  /** Coordinates the click landed at. */
  readonly target: Point;
}

/** Result of a hover action. */
export interface HoverResult {
  /** Coordinates the cursor settled at. */
  readonly target: Point;
}

/** Result of a drag action. */
export interface DragResult {
  /** Coordinates the drag started from. */
  readonly from: Point;
  /** Coordinates the drag ended at. */
  readonly to: Point;
}

/** Result of a move action. */
export interface MoveResult {
  /** Coordinates the cursor settled at. */
  readonly target: Point;
}

/** Options for {@link executeClick}. */
export interface ClickOptions {
  /**
   * Mouse button to press. Defaults to `'left'`. `'right'` produces a
   * context-menu click; `'middle'` is the wheel-button click (rarely used).
   */
  readonly button?: 'left' | 'right' | 'middle';
  /**
   * Number of clicks at the target. `2` dispatches a double-click (the two
   * presses fire back-to-back within the OS double-click window). Defaults
   * to `1`. The humanized approach motion (path + hover dwell) is identical
   * regardless of count — only the final dispatch differs.
   */
  readonly clickCount?: 1 | 2;
}

/**
 * Executes a humanized click on a target.
 *
 * `target` accepts a selector, a `Locator`, or a raw `Point`. The `Point`
 * form is the Computer-Use-style fallback: when an AI agent can *see* a
 * control in a screenshot but has no clean selector for it (icon-only
 * buttons, canvas, SVG), it can click the visible coordinates directly.
 * Coordinate clicks skip auto-scroll and box-relative aim — the caller
 * owns the exact point.
 *
 * Steps:
 *  1. Resolve the target's bounding box (or accept a raw `Point`).
 *  2. Pick a click point inside it — Gaussian-centered so we never click
 *     dead-center, which is itself a bot signal. (Raw `Point` is used as-is.)
 *  3. Generate a Bezier path from the current mouse position to the target.
 *  4. Apply velocity profile + micro-jitter via `humanizePath`.
 *  5. Walk the mouse along the path with timing scaled by personality + speed,
 *     now and then a little too far and back ({@link walkToTarget}).
 *  6. Hover dwell — a real user briefly settles on the target before clicking.
 *  7. Look again. Steps 3–6 take most of a second, and the page may have
 *     reflowed underneath: if the target moved, walk the cursor to where it
 *     is now and report the shift (see {@link followTarget}).
 *  8. Click with the configured button — through `locator.click()` at the
 *     chosen spot, not at raw coordinates.
 *
 * Step 8 is what keeps a humanized click as trustworthy as a plain one.
 * Dispatching at coordinates would click whatever is at that pixel: an
 * overlay covering the target, the neighbor that slid into its place, a
 * disabled button that swallows the event. Going through the locator gives
 * the click Playwright's own actionability checks — visible, stable,
 * enabled, receiving events at that exact point — so it succeeds when
 * `locator.click()` would and fails with the same error when it would not.
 * The cursor is already at the spot, so the dispatch adds no visible motion.
 *
 * Raw `Point` targets have no element to check against and click the
 * coordinates as given.
 *
 * In `speed: 'instant'`, all humanization is bypassed: element targets use
 * Playwright's native `locator.click()`; raw `Point` targets dispatch a
 * single `mouse.click()` at the coordinates.
 */
export async function executeClick(
  target: MouseTarget,
  ctx: MouseContext,
  options: ClickOptions = {},
): Promise<ClickResult> {
  const click = ctx.touch
    ? await ctx.touch.click(target, ctx, options)
    : await clickWithMouse(target, ctx, options);
  ctx.onClick?.(click);
  return click;
}

async function clickWithMouse(
  target: MouseTarget,
  ctx: MouseContext,
  options: ClickOptions,
): Promise<ClickResult> {
  const button = options.button ?? 'left';
  const clickCount = options.clickCount ?? 1;
  // Only surface `clickCount` when it's a double-click — keeps the common
  // single-click dispatch as `{ button }` (no behavioral change for clicks).
  const clickOpts = clickCount > 1 ? { button, clickCount } : { button };

  if (ctx.speed === 'instant') {
    if (isPoint(target)) {
      await ctx.page.mouse.click(target.x, target.y, clickOpts);
      ctx.setMousePosition(target);
      return { target };
    }
    // Playwright's `locator.click()` auto-scrolls the element into view as
    // part of its actionability checks, so we don't need a manual scroll
    // here. Read the box BEFORE the click — the click may navigate away or
    // remove the element, after which `boundingBox()` returns null.
    const locator = toLocator(target, ctx);
    const box = await locator.boundingBox();
    await locator.click(clickOpts);
    const center = box
      ? { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      : ctx.getMousePosition();
    ctx.setMousePosition(center);
    return { target: center };
  }

  // Resolve to a point (+ box for element targets, null for raw Points).
  // Same path drag's grab endpoint uses, so the misclick beat picks a
  // "near-miss outside the box" for elements and "around the point" for
  // raw coordinates.
  const { point: aimedPoint, box } = await resolveTargetPointAndBox(target, ctx, 'click');
  await maybeMisclickBeat(ctx, box, aimedPoint);
  await walkToTarget(aimedPoint, ctx);
  // Commit the position as soon as the cursor arrives, before anything that
  // can throw. Whatever happens next — the page closes, the target is
  // removed, the click is refused — the following action starts from where
  // the cursor really is.
  ctx.setMousePosition(aimedPoint);

  // Hover dwell — a real user briefly settles on the target before clicking.
  const preClickMs = computeDwellTime(
    ctx.personality.dwell.preClickMs,
    ctx.personality.dwell.preClickJitter,
    ctx.personality,
    ctx.speed,
    ctx.rng,
  );
  if (preClickMs > 0) await sleep(preClickMs);

  let targetPoint = aimedPoint;
  if (isPoint(target) || !box) {
    await ctx.page.mouse.click(targetPoint.x, targetPoint.y, clickOpts);
  } else {
    const locator = toLocator(target, ctx);
    const aim = await followTarget(locator, { box, point: aimedPoint }, ctx);
    targetPoint = aim.point;
    await locator.click({ ...clickOpts, position: await positionWithin(locator, aim) });
  }

  // Post-action dwell — a beat after the click before the next action.
  const postActionMs = computeDwellTime(
    ctx.personality.dwell.postActionMs,
    ctx.personality.dwell.postActionJitter,
    ctx.personality,
    ctx.speed,
    ctx.rng,
  );
  if (postActionMs > 0) await sleep(postActionMs);

  return { target: targetPoint };
}

/**
 * Executes a humanized hover. Moves the cursor to the target along a Bezier
 * path, settles on it briefly (the same pre-click dwell `click` uses), and
 * leaves the cursor parked there. No click is dispatched.
 *
 * Useful for hover-triggered UI (tooltips, dropdowns) and for explicitly
 * positioning the cursor when subsequent actions should originate from a
 * specific element.
 *
 * Like {@link executeClick}, the hover is confirmed through the locator
 * once the cursor has arrived (`locator.hover()` at the chosen spot), so it
 * carries Playwright's actionability checks: a hover over an element that is
 * covered or has moved away fails or re-aims instead of quietly hovering
 * something else.
 *
 * In `speed: 'instant'`, delegates to Playwright's native `locator.hover()`
 * — same bypass semantic as click's instant mode.
 */
export async function executeHover(
  target: Locator | string,
  ctx: MouseContext,
): Promise<HoverResult> {
  if (ctx.touch) return ctx.touch.hover(target, ctx);
  const locator = toLocator(target, ctx);

  if (ctx.speed === 'instant') {
    // `locator.hover()` scrolls the element into view and runs the
    // actionability checks itself. Read the box afterwards, once any scroll
    // has happened, so the tracked position is where the cursor now is —
    // briefly, and without insisting: a hover can make its own target go
    // away, and that must not turn a hover that worked into a timeout.
    await locator.hover();
    const box = await locator.boundingBox({ timeout: 1000 }).catch(() => null);
    const center = box
      ? { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      : ctx.getMousePosition();
    ctx.setMousePosition(center);
    return { target: center };
  }

  const arrived = await approach(target, ctx, { waitForVisible: true });
  const aim = await followTarget(locator, arrived, ctx);
  await locator.hover({ position: await positionWithin(locator, aim) });
  return { target: aim.point };
}

/**
 * Walks the cursor to an element purely so the motion is visible — the
 * approach half of a hover, with none of its guarantees. It does not wait
 * for the element to appear and does not check that it can receive events.
 *
 * For actions whose real work is done by a different Playwright call that
 * has its own rules: `selectOption` and `setInputFiles` do not require the
 * control to be un-obscured, and a hidden `<input type="file">` behind a
 * styled button is the normal case. Holding those to hover's checks would
 * make them fail, or stall for the full timeout, where the action itself
 * would have succeeded. Throws right away when the element has no box, so
 * callers can skip the motion and proceed.
 */
export async function executeApproach(target: Locator | string, ctx: MouseContext): Promise<void> {
  if (ctx.touch) return ctx.touch.approach(target, ctx);
  const locator = toLocator(target, ctx);
  const arrived = await approach(target, ctx, { waitForVisible: false });
  await followTarget(locator, arrived, ctx);
}

/**
 * The shared first half of hover-like actions: measure the element, pick a
 * spot inside it, walk there, and settle for the pre-click dwell. Hover
 * never misclicks — it is about settling on an element, not committing an
 * action — so unlike click there is no near-miss beat here.
 */
async function approach(
  target: Locator | string,
  ctx: MouseContext,
  options: { readonly waitForVisible: boolean },
): Promise<Aim> {
  const box = await readBoxWithAutoScroll(target, ctx, 'hover', options);
  const point = pickClickPoint(box, ctx.rng, ctx.personality.mouse.clickSpread);
  await walkToTarget(point, ctx);
  ctx.setMousePosition(point);

  // Use the pre-click dwell as the "settle on the hover target" beat —
  // same shape as click's hover-before-click motion.
  const dwellMs = computeDwellTime(
    ctx.personality.dwell.preClickMs,
    ctx.personality.dwell.preClickJitter,
    ctx.personality,
    ctx.speed,
    ctx.rng,
  );
  if (dwellMs > 0) await sleep(dwellMs);

  return { box, point };
}

/**
 * Executes a humanized drag from one location to another.
 *
 *  0. **Curve-aware viewport check** (element×element drags only): the
 *     drag's main walk uses a Bezier curve whose perpendicular extent
 *     can reach `distance × curvature`. If that worst-case path would
 *     extrude past a viewport edge with the mouse button held, Chrome
 *     engages native edge-scroll-during-drag and walks the page wildly.
 *     We pre-scroll just enough plus a small margin so the worst-case
 *     curve fits. Skipped for raw-`Point` endpoints because scrolling
 *     would shift the element relative to the caller's explicit point.
 *  1. Optionally near-miss the grab — with probability
 *     `personality.mouse.misclickProbability`, the cursor first walks to a
 *     point just outside the `from` target (or near it, for raw-Point
 *     `from`), dwells briefly, then approaches the real grab point. No
 *     mousedown fires at the off-target coordinates.
 *  2. Move the cursor to the `from` target along a Bezier path.
 *  3. Press the left mouse button down — on the element that was asked
 *     for. The grab commits the way a click does, so it gets the same
 *     treatment: if `from` moved during the approach the cursor follows it
 *     ({@link followTarget}), and the press is confirmed through the
 *     locator so it cannot land on whatever covers or replaced the source.
 *     The drop is deliberately *not* checked this way: mid-drag, the thing
 *     under the cursor is the element being dragged, so a "does the drop
 *     target receive events here" check fails on exactly the interfaces
 *     drag exists for. The drop point is only re-measured once, right
 *     after the press, to pick up a reflow that happened on the way in.
 *  4. Optionally near-miss the drop — independent probability roll, same
 *     visual-only shape: cursor walks to a near-miss point with the
 *     button still held, dwells, then continues to the real drop point.
 *     No mouseup fires at the off-target coordinates. The marginal cost
 *     is a small extra detour through `dragover` events on neighbors,
 *     which is already part of normal drag motion.
 *  5. Walk a fresh Bezier path to `to`, with the button still held. This
 *     is the actual drag motion the page sees.
 *  6. Release the button at `to`.
 *
 * Both endpoints accept a CSS selector, a Locator, or a literal `Point` —
 * the last form is essential for canvas/SVG drags where the destination
 * isn't a DOM element. The grab and drop endpoints roll for misclick
 * independently, so a single drag may near-miss either, both, or neither.
 *
 * In `speed: 'instant'`, dispatches a single `mouse.down → move → up`
 * sequence at the resolved endpoints without humanized motion.
 */
export async function executeDrag(
  from: MouseTarget,
  to: MouseTarget,
  ctx: MouseContext,
  options: { readonly withMouse?: boolean } = {},
): Promise<DragResult> {
  // `withMouse` is how the touch pointer asks for this, the mouse drag, on a
  // browser where it has no way to dispatch a touch one.
  if (ctx.touch && !options.withMouse) return ctx.touch.drag(from, to, ctx);
  // Resolve `from` first, scrolling if needed. Then resolve `to` — if the
  // destination is also off-viewport, this triggers a second scroll. That's
  // the right shape for cross-viewport drags: a real user scrolls to grab,
  // then scrolls again to drop, rather than dragging through invisible space.
  //
  // We bracket the resolves with `scrollY` reads to detect any auto-scroll
  // that happened for an element-bound endpoint, then shift raw `Point`
  // endpoints by the same delta. That preserves the *visual relationship*
  // a raw Point has to the view at the time of call — callers typically
  // compute raw Points from element positions they see right now, so when
  // the page scrolls during resolution, the Point should follow. Otherwise
  // a horizontal slider drag ('#thumb' → { x, y }) silently becomes
  // diagonal as soon as the thumb auto-scrolls and the raw Point stays put.
  //
  // `let` because both endpoints may shift during the curve-aware check
  // below.
  const scrollYBeforeResolve = await readScrollY(ctx.page);
  let { point: fromPoint, box: fromBox } = await resolveTargetPointAndBox(from, ctx, 'drag');
  let { point: toPoint, box: toBox } = await resolveTargetPointAndBox(to, ctx, 'drag');
  const resolveScrollDelta = (await readScrollY(ctx.page)) - scrollYBeforeResolve;
  if (resolveScrollDelta !== 0) {
    if (isPoint(from)) fromPoint = { x: fromPoint.x, y: fromPoint.y - resolveScrollDelta };
    if (isPoint(to)) toPoint = { x: toPoint.x, y: toPoint.y - resolveScrollDelta };
  }

  if (ctx.speed === 'instant') {
    if (isPoint(from) || !fromBox) {
      await ctx.page.mouse.move(fromPoint.x, fromPoint.y);
    } else {
      // Same move, through the locator, so the grab is actionability-checked
      // exactly as it is in the humanized path below.
      const locator = toLocator(from, ctx);
      await locator.hover({
        position: await positionWithin(locator, { box: fromBox, point: fromPoint }),
      });
    }
    await ctx.page.mouse.down();
    await ctx.page.mouse.move(toPoint.x, toPoint.y);
    await ctx.page.mouse.up();
    ctx.setMousePosition(toPoint);
    return { from: fromPoint, to: toPoint };
  }

  // 0. Curve-aware viewport headroom. Both endpoints might be individually
  // in-viewport (so per-endpoint auto-scroll didn't fire), yet the Bezier
  // curve between them — control points perpendicular-offset by up to
  // `distance × curvature` — can extrude outside the viewport while the
  // mouse button is held. When that happens Chrome engages its native
  // edge-scroll-during-drag behavior and walks the page wildly.
  //
  // Pre-scroll just enough plus a small margin so the worst-case curve
  // fits. Only applies when both endpoints are element-bound: a page
  // scroll moves both together and preserves their relative geometry.
  // For mixed endpoints, the resolve-time scroll above already shifted
  // any raw Point by the auto-scroll delta — if a curve still wouldn't
  // fit after that, scrolling more would chase its own tail (each scroll
  // shifts the raw Point but lengthens the drag), so we don't.
  if (fromBox && toBox) {
    const scrollDelta = computeCurveScrollDelta(
      fromPoint,
      toPoint,
      ctx.page.viewportSize(),
      ctx.personality.mouse.curvature,
    );
    if (scrollDelta !== 0) {
      await executeScroll({ by: scrollDelta }, ctx, {});
      const refreshedFrom = await resolveTargetPointAndBox(from, ctx, 'drag');
      fromPoint = refreshedFrom.point;
      fromBox = refreshedFrom.box;
      const refreshedTo = await resolveTargetPointAndBox(to, ctx, 'drag');
      toPoint = refreshedTo.point;
      toBox = refreshedTo.box;
    }
  }

  // 1. Maybe near-miss the grab. Same shape as click's misclick beat;
  // `from` commits an action (mousedown), so the misclick principle applies.
  await maybeMisclickBeat(ctx, fromBox, fromPoint);

  // 2. Move to the start of the drag.
  await walkToTarget(fromPoint, ctx);
  ctx.setMousePosition(fromPoint);

  // 3. Press down. Beat between settling on the source and starting to drag
  // — real users don't grab the same frame they arrive.
  const preDragMs = computeDwellTime(
    ctx.personality.dwell.preClickMs,
    ctx.personality.dwell.preClickJitter,
    ctx.personality,
    ctx.speed,
    ctx.rng,
  );
  if (preDragMs > 0) await sleep(preDragMs);

  if (!isPoint(from) && fromBox) {
    const locator = toLocator(from, ctx);
    const aim = await followTarget(locator, { box: fromBox, point: fromPoint }, ctx);
    fromPoint = aim.point;
    fromBox = aim.box;
    await locator.hover({ position: await positionWithin(locator, aim) });
  }
  await ctx.page.mouse.down();

  // The approach is over and nothing has been dragged yet, so this is the
  // one moment the drop target can be re-measured without mistaking the
  // drag's own reflow (a sortable list making room) for the page moving.
  if (!isPoint(to) && toBox) {
    const refreshed = await remeasure(toLocator(to, ctx), { box: toBox, point: toPoint }, ctx);
    if (refreshed) {
      toPoint = refreshed.point;
      toBox = refreshed.box;
    }
  }

  // 4. Maybe near-miss the drop. Independent roll from the grab — a drag
  // may near-miss the grab, the drop, both, or neither. Same visual-only
  // safety: the cursor wanders near `to` and dwells, but mouseup only
  // fires once the cursor has walked to the real drop point in step 5.
  // Dragover events fire on neighbors during the detour, but they were
  // already firing along the natural drag path — the misclick adds a
  // small extra loop, which is exactly what an exploratory drop attempt
  // looks like in real human use.
  await maybeMisclickBeat(ctx, toBox, toPoint);

  // 5. Walk to the destination with the button still held. `walkCursorTo`
  // generates a fresh humanized path from the cursor's current position
  // (which may be the misclick point from step 4, or `fromPoint` if no
  // misclick fired) to `toPoint`.
  await walkCursorTo(toPoint, ctx);

  // 6. Release. Post-action dwell so the next action doesn't fire in the
  // same frame as the drop.
  await ctx.page.mouse.up();
  ctx.setMousePosition(toPoint);

  const postActionMs = computeDwellTime(
    ctx.personality.dwell.postActionMs,
    ctx.personality.dwell.postActionJitter,
    ctx.personality,
    ctx.speed,
    ctx.rng,
  );
  if (postActionMs > 0) await sleep(postActionMs);

  return { from: fromPoint, to: toPoint };
}

/**
 * Moves the cursor to `target` along a humanized Bezier path. Pure
 * positioning — no settle dwell, no element interaction, no event beyond
 * the standard mousemove sequence from walking the path. Accepts the same
 * `MouseTarget` shape as `drag`'s endpoints (Locator | string | Point).
 *
 * Distinct from `executeHover`:
 *
 *  - `move` is positional. Pass coordinates or an element; the cursor
 *    arrives and stops. Use this for canvas painting, slider drags
 *    composed with separate up/down, placement before a keyboard press, or cinematic
 *    beats where the cursor should pause somewhere with no element under it.
 *  - `hover` is element-bound and includes the post-arrival dwell that
 *    lets hover-state UI fire (tooltips, dropdown reveals).
 *
 * In `speed: 'instant'`, dispatches a single `page.mouse.move()` to the
 * resolved coordinates — same bypass semantic as the rest of the mouse
 * primitives in instant mode.
 */
export async function executeMove(target: MouseTarget, ctx: MouseContext): Promise<MoveResult> {
  if (ctx.touch) return ctx.touch.move(target, ctx);
  const { point, box } = await resolveTargetPointAndBox(target, ctx, 'move');

  if (ctx.speed === 'instant') {
    await ctx.page.mouse.move(point.x, point.y);
    ctx.setMousePosition(point);
    return { target: point };
  }

  await walkToTarget(point, ctx);
  ctx.setMousePosition(point);
  if (isPoint(target) || !box) return { target: point };

  // Positional, so nothing is checked or dispatched on arrival — but "move to
  // this element" should still end on the element, wherever it is by then.
  const aim = await followTarget(toLocator(target, ctx), { box, point }, ctx);
  return { target: aim.point };
}

/** A reach shorter than this has no momentum to carry the cursor past its end. */
const OVERSHOOT_MIN_REACH_PX = 100;

/** How far past the end it goes: a share of the reach, within what reads as a slip. */
const OVERSHOOT_RATIO_MIN = 0.03;
const OVERSHOOT_RATIO_MAX = 0.08;
const OVERSHOOT_MIN_PX = 6;
const OVERSHOOT_MAX_PX = 30;

/** How far to either side of straight ahead, in radians. */
const OVERSHOOT_SWERVE = 0.35;

/**
 * Walks the cursor to the point an action is aimed at — the approach. With
 * probability `personality.mouse.overshootProbability` it goes a little too
 * far, stops, and comes back.
 *
 * The approach itself is drawn from the session's own stream, whichever of the
 * two points it ends at, and always takes the same draws. Everything about the
 * overshoot (whether, how far, the way back) comes from `overshootRng`. So a
 * run without one is the run it always was, and one with it goes back to that
 * run as soon as the cursor is on the target.
 *
 * Ends at `to` exactly. An element that moved in the meantime is the business
 * of {@link followTarget}, which looks once the approach is over; the way back
 * is part of the approach.
 */
async function walkToTarget(to: Point, ctx: MouseContext): Promise<void> {
  const past = maybeOvershoot(ctx.getMousePosition(), to, ctx);
  await walkCursorTo(past ?? to, ctx);
  if (!past) return;

  ctx.setMousePosition(past);
  // Shorter than the beat of a misclick: this is a hand correcting itself, not
  // someone noticing they are in the wrong place.
  const noticeMs = computeDwellTime(
    ctx.personality.dwell.preClickMs / 2,
    ctx.personality.dwell.preClickJitter,
    ctx.personality,
    ctx.speed,
    ctx.overshootRng,
  );
  if (noticeMs > 0) await sleep(noticeMs);
  await walkCursorTo(to, ctx, ctx.overshootRng);
}

/**
 * Where an approach from `from` to `to` ends up when it overshoots, or `null`
 * when it does not: the roll said no, the reach is too short, or the target
 * is against the edge of the viewport and there is nowhere to go.
 */
function maybeOvershoot(from: Point, to: Point, ctx: MouseContext): Point | null {
  // The roll comes first, so that each approach makes one whatever follows.
  if (!ctx.overshootRng.chance(ctx.personality.mouse.overshootProbability)) return null;
  const reach = Math.hypot(to.x - from.x, to.y - from.y);
  if (reach < OVERSHOOT_MIN_REACH_PX) return null;

  const share = ctx.overshootRng.nextFloat(OVERSHOOT_RATIO_MIN, OVERSHOOT_RATIO_MAX);
  const distance = clamp(reach * share, OVERSHOOT_MIN_PX, OVERSHOOT_MAX_PX);
  const heading =
    Math.atan2(to.y - from.y, to.x - from.x) +
    ctx.overshootRng.nextFloat(-OVERSHOOT_SWERVE, OVERSHOOT_SWERVE);
  const past = {
    x: to.x + Math.cos(heading) * distance,
    y: to.y + Math.sin(heading) * distance,
  };

  const viewport = ctx.page.viewportSize();
  if (!viewport) return past;
  const reachable = {
    x: clamp(past.x, 0, viewport.width - 1),
    y: clamp(past.y, 0, viewport.height - 1),
  };
  const room = Math.hypot(reachable.x - to.x, reachable.y - to.y);
  return room < OVERSHOOT_MIN_PX ? null : reachable;
}

/** Element-bound actions take a selector or a ready-made `Locator`. */
export function toLocator(target: Locator | string, ctx: MouseContext): Locator {
  return typeof target === 'string' ? ctx.page.locator(target) : target;
}

/**
 * Resolves a mouse target (selector, Locator, or raw Point) to absolute
 * coordinates, plus the bounding box when the target is element-bound. Raw
 * `Point` targets get `box: null` — there's no element, just a coordinate —
 * and pass through untouched: the caller chose explicit coordinates, so we
 * don't auto-scroll (which has no element to track).
 *
 * The box is what lets the misclick beat pick a "near-miss outside the box"
 * for element-bound targets and a "near-miss around the point" for
 * raw-coordinate ones, and what {@link followTarget} later compares against.
 *
 * `action` only makes the error message meaningful when an element lookup
 * fails — "Cannot drag: …" reads better than a generic "cannot resolve".
 */
export async function resolveTargetPointAndBox(
  target: MouseTarget,
  ctx: MouseContext,
  action: 'drag' | 'click' | 'move',
): Promise<{ point: Point; box: BoundingBox | null }> {
  if (isPoint(target)) return { point: target, box: null };
  const box = await readBoxWithAutoScroll(target, ctx, action);
  const point = pickClickPoint(box, ctx.rng, ctx.personality.mouse.clickSpread);
  return { point, box };
}

/**
 * Reads the target's bounding box, auto-scrolling first when the box is
 * outside the viewport. Returns the (post-scroll, if applicable) box —
 * never null. Throws with the action name baked into the message when the
 * element has no box or vanishes mid-scroll.
 *
 * Why this exists: Playwright's `page.mouse.move/click` use viewport
 * coordinates, not document coordinates. For an element below the fold,
 * `locator.boundingBox()` returns a y > viewport height — dispatching a
 * mouse move to that point lands off-screen and the click silently misses.
 * Real users scroll to bring the element into view before clicking, so we
 * do the same: humanized scroll (`block: 'center'`) in regular speed modes,
 * `scrollIntoViewIfNeeded` snap in `'instant'`.
 *
 * The viewport check uses the box's geometric center: if the center sits
 * inside the visible viewport, the click will land somewhere visible even
 * with personality-driven Gaussian spread, so no scroll fires. This also
 * gracefully handles elements larger than the viewport — the center-in-view
 * rule prevents an impossible "scroll until fully visible" loop.
 *
 * `waitForVisible` (the default) first waits for the element to be visible,
 * with the page's timeout, the way every Playwright action does. Without it
 * an element that is attached but not shown yet — a button fading in, a
 * panel still opening — has no box, and the humanized action would fail on
 * the spot where the plain one would have waited. {@link executeApproach}
 * turns it off: there a missing box means "nothing to walk to", right away.
 */
export async function readBoxWithAutoScroll(
  target: Locator | string,
  ctx: MouseContext,
  action: 'click' | 'hover' | 'drag' | 'move',
  options: { readonly waitForVisible: boolean } = { waitForVisible: true },
): Promise<BoundingBox> {
  const locator = toLocator(target, ctx);
  if (options.waitForVisible) await locator.waitFor({ state: 'visible' });
  let box = await locator.boundingBox();
  if (!box) {
    throw new Error(
      `Cannot ${action}: element not found or has no bounding box (target: ${describeTarget(target)})`,
    );
  }

  // Playwright returns null from `viewportSize()` when no explicit viewport
  // is set (rare — requires omitting `viewport` from newContext options).
  // In that case we fall back to the pre-fix behavior; nothing better to do
  // without a known viewport size to compare against.
  const viewport = ctx.page.viewportSize();
  if (viewport && !isBoxCenterInViewport(box, viewport)) {
    if (ctx.speed === 'instant') {
      await locator.scrollIntoViewIfNeeded();
    } else {
      // Humanized scroll. `block: 'center'` lands the target in the middle
      // of the viewport, which is what real users do when they're about to
      // interact with something — they scroll until they can comfortably
      // see it, not until it just barely peeks past the edge. `'nearest'`
      // would feel robotic: minimum-scroll places the element right at the
      // viewport boundary, which no human reaches for.
      await executeScroll(locator, ctx, { block: 'center' });
    }
    box = await locator.boundingBox();
    if (!box) {
      throw new Error(
        `Cannot ${action}: element disappeared after scrolling into view (target: ${describeTarget(target)})`,
      );
    }
  }

  return box;
}

/** Where the cursor is headed: a spot, and the box it was chosen inside. */
export interface Aim {
  readonly box: BoundingBox;
  readonly point: Point;
}

/**
 * How far, in CSS pixels, the aim point has to move before it counts as the
 * target having shifted. Two reads of an unchanged layout can differ by a
 * fraction of a pixel (fractional scroll offsets, zoom rounding); that is
 * noise, not a page moving under the cursor.
 */
const TARGET_SHIFT_TOLERANCE_PX = 1;

/**
 * How many times the cursor re-aims at a target that keeps moving before it
 * stops chasing. This only bounds the visible chase: the action that follows
 * is dispatched relative to the element, so it lands on the right element
 * however many times it moved.
 */
export const MAX_REAIMS = 3;

/**
 * Looks at the target again after the cursor has travelled to it, and
 * follows it if it moved.
 *
 * A humanized approach takes most of a second, and pages are rarely still
 * for that long: images load, banners slide in, lists re-sort. The spot
 * picked before the walk can be empty, or occupied by something else, by
 * the time the cursor arrives. So measure again; if the element is
 * somewhere else, walk the short distance to it and settle, the way a
 * person corrects when the thing they were reaching for jumps. Repeat until
 * it holds still, up to {@link MAX_REAIMS} times.
 *
 * Each correction is reported through `ctx.onTargetShift`. On a page that
 * holds still this costs one extra measurement and consumes no randomness,
 * so seeded runs are unchanged.
 */
async function followTarget(locator: Locator, aim: Aim, ctx: MouseContext): Promise<Aim> {
  let current = aim;
  for (let reaims = 0; reaims < MAX_REAIMS; reaims++) {
    const moved = await remeasure(locator, current, ctx);
    if (!moved) return current;
    current = moved;

    // A shift can push the target out of view altogether.
    const viewport = ctx.page.viewportSize();
    if (viewport && !isBoxCenterInViewport(current.box, viewport)) {
      await executeScroll(locator, ctx, { block: 'center' });
      const scrolled = await locator.boundingBox();
      if (scrolled)
        current = { box: scrolled, point: reproject(current.point, current.box, scrolled) };
    }

    await walkCursorTo(current.point, ctx);
    ctx.setMousePosition(current.point);

    const settleMs = computeDwellTime(
      ctx.personality.dwell.preClickMs,
      ctx.personality.dwell.preClickJitter,
      ctx.personality,
      ctx.speed,
      ctx.rng,
    );
    if (settleMs > 0) await sleep(settleMs);
  }
  return current;
}

/**
 * Measures the target again and, if the aim point is no longer where it
 * was, reports the shift and returns the corrected aim. Returns `null` when
 * nothing moved — or when the element currently has no box at all, which is
 * left for the action's own actionability wait to sort out rather than
 * guessed at here.
 */
export async function remeasure(
  locator: Locator,
  aim: Aim,
  ctx: MouseContext,
): Promise<Aim | null> {
  const box = await locator.boundingBox();
  if (!box) return null;
  const point = reproject(aim.point, aim.box, box);
  const dx = point.x - aim.point.x;
  const dy = point.y - aim.point.y;
  if (Math.hypot(dx, dy) < TARGET_SHIFT_TOLERANCE_PX) return null;
  ctx.onTargetShift?.({ dx: roundToHundredths(dx), dy: roundToHundredths(dy) });
  return { box, point };
}

/**
 * Carries a point from one measurement of an element to the next: the same
 * fraction of the way across the box. For a box that only moved this is a
 * plain translation; for one that also resized it keeps the point inside.
 */
export function reproject(point: Point, from: BoundingBox, to: BoundingBox): Point {
  const fx = from.width > 0 ? (point.x - from.x) / from.width : 0.5;
  const fy = from.height > 0 ? (point.y - from.y) / from.height : 0.5;
  return { x: to.x + fx * to.width, y: to.y + fy * to.height };
}

/**
 * Converts an aim into the `position` option of `locator.click()` /
 * `locator.hover()`, so Playwright lands on exactly the pixel the cursor is
 * resting on.
 *
 * `position` is measured from the element's padding box while
 * `boundingBox()` describes its border box, so the border width has to come
 * off. It is read the way Playwright itself reads it when it turns
 * `position` back into a point — `parseInt` of the computed width — which
 * makes the two conversions cancel exactly instead of drifting by a
 * fractional border.
 *
 * If the element cannot be read (detached between two calls), fall back to
 * no border: the action that follows will report what is actually wrong.
 */
export async function positionWithin(locator: Locator, aim: Aim): Promise<Point> {
  const border = await locator
    .evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        left: Number.parseInt(style.borderLeftWidth, 10) || 0,
        top: Number.parseInt(style.borderTopWidth, 10) || 0,
      };
    })
    .catch(() => ({ left: 0, top: 0 }));
  return {
    x: aim.point.x - aim.box.x - border.left,
    y: aim.point.y - aim.box.y - border.top,
  };
}

function roundToHundredths(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * True when the box's center sits inside the viewport. Center-based rather
 * than corner-based so elements that straddle a viewport edge but have
 * their click target visible don't trigger an unnecessary scroll.
 *
 * Trade-off: for elements larger than the viewport, the Gaussian click
 * point could land outside the visible area in the extreme tail of the
 * distribution. Acceptable because typical `clickSpread` values keep ±3σ
 * well inside any element bigger than the viewport.
 */
export function isBoxCenterInViewport(
  box: BoundingBox,
  viewport: { readonly width: number; readonly height: number },
): boolean {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  return cx >= 0 && cx <= viewport.width && cy >= 0 && cy <= viewport.height;
}

/**
 * Reads the page's current vertical scroll position. Used in `executeDrag`
 * to detect auto-scroll that happened during endpoint resolution and
 * mirror it onto raw `Point` endpoints (preserving the drag's geometry).
 *
 * Defensive against test mocks that don't implement `page.evaluate`
 * (returns `0`, matching "no scroll happened"). Real Playwright `Page`
 * always has `evaluate`.
 */
export async function readScrollY(page: Page): Promise<number> {
  if (typeof page.evaluate !== 'function') return 0;
  return page.evaluate(() => window.scrollY);
}

/**
 * Safety margin (in CSS pixels) between the predicted drag-curve bounds
 * and the viewport edge. Small enough that the pre-scroll stays close to
 * "the minimum needed," large enough that micro-jitter or rounding doesn't
 * still push the curve past the edge.
 */
const CURVE_VIEWPORT_MARGIN = 20;

/**
 * Computes how far to scroll the page (positive = down, negative = up) so
 * the Bezier curve a drag would walk from `from` to `to` fits entirely
 * inside the viewport. Returns `0` if no scroll is needed.
 *
 * The Bezier path (see {@link import('@humanjs/core').bezierPath}) places
 * two control points perpendicular-offset by up to `distance × curvature`
 * in either direction. The curve itself stays within that perpendicular
 * band, so a conservative worst-case bounding box is the from→to line
 * inflated by `distance × curvature` on each side.
 *
 * Scroll just enough to bring whichever side overflows the most into the
 * viewport, plus a small {@link CURVE_VIEWPORT_MARGIN} so the curve
 * doesn't graze the edge. We only handle vertical overflow — pages
 * almost always scroll vertically and the horizontal axis rarely has
 * room to gain headroom from.
 *
 * If both top and bottom overflow (the drag's worst-case bounding box is
 * taller than the viewport), pick the larger overflow and live with the
 * partial fix — there's no scroll position that fully contains a curve
 * bigger than the viewport.
 */
function computeCurveScrollDelta(
  from: Point,
  to: Point,
  viewport: { readonly width: number; readonly height: number } | null,
  curvature: number,
): number {
  if (!viewport) return 0;

  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const perpendicularExtent = distance * curvature;

  const minY = Math.min(from.y, to.y) - perpendicularExtent;
  const maxY = Math.max(from.y, to.y) + perpendicularExtent;

  const topOverflow = -minY + CURVE_VIEWPORT_MARGIN;
  const bottomOverflow = maxY + CURVE_VIEWPORT_MARGIN - viewport.height;

  // Positive return → scroll page DOWN (elements move UP in viewport).
  // Negative return → scroll page UP (elements move DOWN in viewport).
  if (bottomOverflow > 0 && bottomOverflow >= topOverflow) return bottomOverflow;
  if (topOverflow > 0) return -topOverflow;
  return 0;
}

/** Type guard for raw `Point` targets — distinguishes them from Locator/string. */
export function isPoint(target: MouseTarget): target is Point {
  return (
    typeof target === 'object' &&
    target !== null &&
    !('boundingBox' in target) &&
    typeof (target as Point).x === 'number' &&
    typeof (target as Point).y === 'number'
  );
}

/** Bounding box returned by Playwright's `Locator.boundingBox()`. */
export interface BoundingBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Range, in CSS pixels, that a misclick lands outside the target's bounding box. */
const MISCLICK_OFFSET_MIN = 5;
const MISCLICK_OFFSET_MAX = 15;

/**
 * Performs the "near-miss" beat shared by `click` and both endpoints of
 * `drag`: with probability `personality.mouse.misclickProbability`, walks
 * the cursor to a point just outside (or near, for raw-Point targets) the
 * commit point, dwells briefly, then returns. The caller continues from
 * wherever the cursor lands — usually with its own walk to the real point.
 *
 * No click / mousedown / mouseup is dispatched at the off-target
 * coordinates. The misclick is visible cursor motion only.
 *
 * Two flavors:
 *  - `box` non-null: pick a point just outside one of the four edges.
 *    Used for element-bound targets where "outside the box" has obvious
 *    geometry.
 *  - `box` null: pick a point 5–15 px from the target Point in a random
 *    direction. Used for raw-Point targets (canvas/SVG drags), where there
 *    is no box but the action still commits at a specific coordinate.
 *
 * Skipped (no beat) in three cases:
 *  1. The probability roll comes up under the threshold.
 *  2. The cursor is already on the target — there's no approach to miss
 *     when you're already hovering the element. A real user doesn't aim
 *     away from a button they're already on. The probability roll still
 *     consumes one RNG value in this case (kept *before* the cursor-on-
 *     target check) so seeded runs stay deterministic regardless of
 *     where the cursor happened to start.
 *  3. The candidate near-miss would have to be clamped back onto the
 *     target (target pinned at the viewport edge). Better to commit
 *     cleanly than fake a degenerate "miss" that lands on the target.
 */
async function maybeMisclickBeat(
  ctx: MouseContext,
  box: BoundingBox | null,
  targetPoint: Point,
): Promise<void> {
  if (!ctx.rng.chance(ctx.personality.mouse.misclickProbability)) return;

  // Skip when cursor is already on/near the target — no approach to miss.
  // Important: this check runs AFTER the chance() roll above so the RNG
  // sequence stays identical regardless of where the cursor happened to
  // start, preserving seed-level determinism across runs.
  if (cursorAlreadyOnTarget(ctx.getMousePosition(), box, targetPoint)) return;

  const viewport = ctx.page.viewportSize();
  const misclickPoint = box
    ? pickMisclickOutsideBox(box, ctx.rng, viewport)
    : pickMisclickAroundPoint(targetPoint, ctx.rng, viewport);

  if (misclickPoint === null) return;

  await walkCursorTo(misclickPoint, ctx);
  ctx.setMousePosition(misclickPoint);

  const realizeMs = computeDwellTime(
    ctx.personality.dwell.preClickMs,
    ctx.personality.dwell.preClickJitter,
    ctx.personality,
    ctx.speed,
    ctx.rng,
  );
  if (realizeMs > 0) await sleep(realizeMs);
}

/**
 * True when the cursor is already on (or close enough to) the target.
 * Used by {@link maybeMisclickBeat} to skip the near-miss beat when
 * there's no approach to overshoot.
 *
 * For element-bound targets (`box` non-null): inside the bounding box.
 * For raw-Point targets (`box` null): within `MISCLICK_OFFSET_MIN` px
 * of the target coordinate — at that distance any "outside" near-miss
 * would be barely-outside, defeating the visual signal anyway.
 */
function cursorAlreadyOnTarget(
  current: Point,
  box: BoundingBox | null,
  targetPoint: Point,
): boolean {
  if (box) {
    return (
      current.x >= box.x &&
      current.x <= box.x + box.width &&
      current.y >= box.y &&
      current.y <= box.y + box.height
    );
  }
  const dx = current.x - targetPoint.x;
  const dy = current.y - targetPoint.y;
  return Math.hypot(dx, dy) < MISCLICK_OFFSET_MIN;
}

/**
 * Picks a point just outside the target's bounding box — the "near-miss"
 * coordinates the cursor visits before correcting to the real click point.
 *
 * Process:
 *
 *  1. Pick one of the four edges to miss toward (top/right/bottom/left).
 *  2. Pick an outward offset (5–15 px) — far enough to read as a miss,
 *     close enough to read as a correctable wobble.
 *  3. Pick a position along that edge (biased toward the middle 60%, so we
 *     don't miss past a corner where the wobble reads as wild).
 *  4. Clamp to the viewport, since the cursor can't legally land off-screen.
 *  5. If clamping pulled the point back inside the target's box (target sits
 *     at the viewport edge), return `null` — the caller skips the misclick
 *     this round rather than produce a "near-miss" that lands on the target.
 */
function pickMisclickOutsideBox(
  box: BoundingBox,
  rng: Rng,
  viewport: { readonly width: number; readonly height: number } | null,
): Point | null {
  const edge = rng.nextInt(0, 4); // 0=top, 1=right, 2=bottom, 3=left
  const offset = rng.nextFloat(MISCLICK_OFFSET_MIN, MISCLICK_OFFSET_MAX);
  const along = rng.nextFloat(0.2, 0.8);

  let x: number;
  let y: number;
  if (edge === 0) {
    x = box.x + box.width * along;
    y = box.y - offset;
  } else if (edge === 1) {
    x = box.x + box.width + offset;
    y = box.y + box.height * along;
  } else if (edge === 2) {
    x = box.x + box.width * along;
    y = box.y + box.height + offset;
  } else {
    x = box.x - offset;
    y = box.y + box.height * along;
  }

  if (viewport) {
    x = clamp(x, 0, viewport.width - 1);
    y = clamp(y, 0, viewport.height - 1);
  }

  // Clamping pulled the point back inside the box → the misclick is
  // impossible at the viewport edge; skip it rather than fake one.
  const insideBox = x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;
  if (insideBox) return null;

  return { x, y };
}

/**
 * Picks a point near (but not on) a raw target coordinate — the no-box
 * analog of {@link pickMisclickOutsideBox}, used for `drag`'s raw-`Point`
 * `from` endpoint (canvas / SVG / pixel-precise targets).
 *
 * Process:
 *  1. Pick a random direction (angle in radians).
 *  2. Pick a distance (5–15 px), same range as the box case.
 *  3. Clamp to the viewport.
 *  4. If clamping pulled the candidate exactly onto the target (target
 *     pinned to the viewport corner with no usable direction), return
 *     `null` so the caller skips the misclick rather than fake one.
 *
 * The target is treated as a zero-sized box: any non-zero offset puts the
 * misclick "outside," which is the right semantic for a pixel-precise
 * action committing at the exact coordinate.
 */
function pickMisclickAroundPoint(
  target: Point,
  rng: Rng,
  viewport: { readonly width: number; readonly height: number } | null,
): Point | null {
  const angle = rng.nextFloat(0, Math.PI * 2);
  const distance = rng.nextFloat(MISCLICK_OFFSET_MIN, MISCLICK_OFFSET_MAX);

  let x = target.x + Math.cos(angle) * distance;
  let y = target.y + Math.sin(angle) * distance;

  if (viewport) {
    x = clamp(x, 0, viewport.width - 1);
    y = clamp(y, 0, viewport.height - 1);
  }

  if (x === target.x && y === target.y) return null;

  return { x, y };
}

/**
 * Picks a click point inside the bounding box. Gaussian-centered so the
 * majority of clicks land near the visual center but with natural spread.
 * Clamped to never fall outside the element.
 */
export function pickClickPoint(box: BoundingBox, rng: Rng, clickSpread: number): Point {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  // Standard deviation scales with each dimension separately, so wide
  // elements scatter horizontally and tall elements scatter vertically.
  // The clickSpread fraction comes from the personality — precise users
  // cluster near center, distracted users scatter across the target.
  const sigmaX = box.width * clickSpread;
  const sigmaY = box.height * clickSpread;
  const x = clamp(cx + rng.nextGaussian(0, sigmaX), box.x, box.x + box.width);
  const y = clamp(cy + rng.nextGaussian(0, sigmaY), box.y, box.y + box.height);
  return { x, y };
}

function describeTarget(target: MouseTarget): string {
  if (isPoint(target)) return `point(${target.x}, ${target.y})`;
  return typeof target === 'string' ? target : (target.toString?.() ?? 'locator');
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
