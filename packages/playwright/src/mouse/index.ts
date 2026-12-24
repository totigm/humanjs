import type { Point, Rng, TargetShift } from '@humanjs/core';
import type { Locator, Page } from 'playwright';
import { type CursorContext, walkCursorTo } from '../internal/mouse-walk';
import { computeDwellTime, sleep } from '../internal/timing';
import { executeScroll } from '../scroll';
import type { TouchGestures } from '../touch/gestures';
import { findHidingPanel } from './panels';
import { type Aim, type BoundingBox, inspectSpot, LOOK_TIMEOUT_MS } from './spot';

/** Runtime dependencies for a humanized mouse action. */
export interface MouseContext extends CursorContext {
  /**
   * What decides about overshoots, derived from the seed. A stream of its own,
   * so that rolling for one leaves every other draw of the session alone.
   */
  readonly overshootRng: Rng;
  /**
   * The stream corrections are drawn from. How many there are is up to the
   * page and to when it moves, and must not decide what the rest of a seeded
   * session does.
   */
  readonly reaimRng: Rng;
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
   * is the mouse, and what the two have in common.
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
    const locator = toLocator(target, ctx);
    const landing = await locateInstantClick(locator);
    await locator.click(clickOpts);
    const landed = landing ?? ctx.getMousePosition();
    ctx.setMousePosition(landed);
    return { target: landed };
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
    const rested = await restOn(
      locator,
      await followTarget(locator, { box, point: aimedPoint }, ctx),
      ctx,
    );
    await locator.click({ ...clickOpts, position: rested.position });
    // Playwright scrolls to get a target out from under something. The click
    // may also have changed the page, but where the element is now is closer
    // to the truth than where it was before the scroll.
    targetPoint = rested.isCovered ? await catchUp(locator, rested, ctx) : rested.point;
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
    const box = await measure(locator);
    const center = box
      ? (await ontoElement(locator, { box, point: centerOf(box) })).point
      : ctx.getMousePosition();
    ctx.setMousePosition(center);
    return { target: center };
  }

  const arrived = await approach(target, ctx, { waitForVisible: true });
  const hovered = await hoverSpot(locator, await followTarget(locator, arrived, ctx), ctx);
  return { target: hovered.point };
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
  const { point } = await pickAim(toLocator(target, ctx), box, ctx);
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
 *  0. **Both ends on screen.** `from` is scrolled to if needed. Then, if `to`
 *     is off screen but close enough to fit next to it, one scroll shows both.
 *     The same step makes room for the drag's own path (element×element drags
 *     only): it is a Bezier curve whose perpendicular extent can reach
 *     `distance × curvature`, and if that worst case would extrude past a
 *     viewport edge with the mouse button held, Chrome engages native
 *     edge-scroll-during-drag and walks the page wildly. Making room is
 *     skipped for raw-`Point` endpoints because scrolling would shift the
 *     element relative to the caller's explicit point.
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
 *     after the press, to pick up a reflow that happened on the way in, and
 *     scrolled to, button held, when the two are too far apart to be on
 *     screen together ({@link findDropTarget}).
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
 * Whatever goes wrong after the press, the button does not stay down.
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
  const isInstant = ctx.speed === 'instant';

  // 0. Both ends on screen, with headroom for the curve between them.
  const ends = await locateDragEnds(from, to, ctx, {
    curvature: isInstant ? null : ctx.personality.mouse.curvature,
  });
  let { point: fromPoint } = ends.from;
  const { box: fromBox } = ends.from;
  let { point: toPoint, box: toBox } = ends.to;

  if (!isInstant) {
    // 1. Maybe near-miss the grab. Same shape as click's misclick beat;
    // `from` commits an action (mousedown), so the misclick principle applies.
    await maybeMisclickBeat(ctx, fromBox, fromPoint);

    // 2. Move to the start of the drag.
    await walkToTarget(fromPoint, ctx);
    ctx.setMousePosition(fromPoint);

    // Beat between settling on the source and starting to drag — real users
    // don't grab the same frame they arrive.
    const preDragMs = computeDwellTime(
      ctx.personality.dwell.preClickMs,
      ctx.personality.dwell.preClickJitter,
      ctx.personality,
      ctx.speed,
      ctx.rng,
    );
    if (preDragMs > 0) await sleep(preDragMs);
  }

  // 3. Press down.
  if (!isPoint(from) && fromBox) {
    const locator = toLocator(from, ctx);
    const aim = { box: fromBox, point: fromPoint };
    const grabbed = await hoverSpot(
      locator,
      isInstant ? aim : await followTarget(locator, aim, ctx),
      ctx,
    );
    fromPoint = grabbed.point;
  } else if (isInstant) {
    await ctx.page.mouse.move(fromPoint.x, fromPoint.y);
    ctx.setMousePosition(fromPoint);
  }
  await ctx.page.mouse.down();

  try {
    if (!isPoint(to) && toBox) {
      const drop = await findDropTarget(to, { box: toBox, point: toPoint }, ctx);
      toPoint = drop.point;
      toBox = drop.box;
    }

    if (isInstant) {
      await ctx.page.mouse.move(toPoint.x, toPoint.y);
    } else {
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
    }
  } catch (error) {
    await letGo(ctx);
    throw error;
  }

  // 6. Release. Post-action dwell so the next action doesn't fire in the
  // same frame as the drop.
  await ctx.page.mouse.up();
  ctx.setMousePosition(toPoint);

  if (!isInstant) {
    const postActionMs = computeDwellTime(
      ctx.personality.dwell.postActionMs,
      ctx.personality.dwell.postActionJitter,
      ctx.personality,
      ctx.speed,
      ctx.rng,
    );
    if (postActionMs > 0) await sleep(postActionMs);
  }

  return { from: fromPoint, to: toPoint };
}

/** One end of a drag: a spot, and the box it is in unless it is a raw `Point`. */
interface DragEnd {
  readonly point: Point;
  readonly box: BoundingBox | null;
}

/**
 * Finds both ends of a drag, and scrolls so that both are on screen if they
 * fit. If they do not, `from` is on screen and `to` is wherever that leaves it.
 *
 * `curvature` is that of the path between them, for the mouse, which must not
 * leave the viewport with the button held; `null` if there is no such path.
 */
export async function locateDragEnds(
  from: MouseTarget,
  to: MouseTarget,
  ctx: MouseContext,
  { curvature }: { readonly curvature: number | null },
): Promise<{ readonly from: DragEnd; readonly to: DragEnd }> {
  // A finger cannot scroll the panel the drop is in once it holds something, so
  // that comes before anything else. The cursor can: see `findDropTarget`.
  if (ctx.touch && !isPoint(to)) {
    await toLocator(to, ctx).waitFor({ state: 'visible' });
    await scrollPanelsTo(toLocator(to, ctx), ctx);
  }

  // What to grab comes first, scrolling to it if needed.
  //
  // We bracket that with `scrollY` reads to detect the scroll, then shift a
  // raw `to` by the same delta. That preserves the *visual relationship*
  // a raw Point has to the view at the time of call — callers typically
  // compute raw Points from element positions they see right now, so when
  // the page scrolls during resolution, the Point should follow. Otherwise
  // a horizontal slider drag ('#thumb' → { x, y }) silently becomes
  // diagonal as soon as the thumb auto-scrolls and the raw Point stays put.
  const scrollYBeforeGrab = await readScrollY(ctx.page);
  const source = await resolveTargetPointAndBox(from, ctx, 'drag');
  if (isPoint(to)) {
    const scrolled = (await readScrollY(ctx.page)) - scrollYBeforeGrab;
    return {
      from: source,
      to: { point: scrolled === 0 ? to : { x: to.x, y: to.y - scrolled }, box: null },
    };
  }

  // Measured, not scrolled to: that could take `from` off screen again.
  const drop = await aimAt(to, ctx, 'drag');
  // Where it would be on the page says nothing while a panel hides it. The panel
  // is scrolled once the source is in hand.
  if (await findHidingPanel(toLocator(to, ctx))) return { from: source, to: drop };

  const viewport = await readViewport(ctx);
  const scrollDelta = viewport ? computeDragScrollDelta(source, drop, viewport, curvature) : 0;
  if (scrollDelta === 0) return { from: source, to: drop };

  const scrollYBefore = await readScrollY(ctx.page);
  await executeScroll({ by: scrollDelta }, ctx, {});
  if (isPoint(from)) {
    const scrolled = (await readScrollY(ctx.page)) - scrollYBefore;
    const point = { x: source.point.x, y: source.point.y - scrolled };
    return { from: { point, box: null }, to: await aimAt(to, ctx, 'drag') };
  }
  return { from: await aimAt(from, ctx, 'drag'), to: await aimAt(to, ctx, 'drag') };
}

/**
 * Where to drop, now that the button is down and nothing has been dragged yet.
 * This is the one moment the target can be measured again without mistaking
 * the drag's own reflow (a sortable list making room) for the page moving.
 *
 * Interfaces react to being grabbed: "Drag files here" becomes "Release to
 * drop", a placeholder that looks the same appears next to the target. A
 * target that no longer answers to its name is still where it was measured.
 *
 * One that is off screen is scrolled to with the button held, which is what
 * the wheel is for when the thing in your hand has to go further than you can
 * see. In your hand first: a browser decides what is being dragged by looking
 * under the spot that was pressed when the cursor first moves, and after a
 * scroll something else is there.
 */
async function findDropTarget(target: Locator | string, aim: Aim, ctx: MouseContext): Promise<Aim> {
  const locator = toLocator(target, ctx);
  const { aim: found } = await lookAgain(locator, aim, ctx);
  const viewport = await readViewport(ctx);
  const isOnScreen = (point: Point) => !viewport || isInViewport(point, viewport);
  if (isOnScreen(found.point) && !(await findHidingPanel(locator))) return found;

  const held = ctx.getMousePosition();
  const lifted = {
    x: held.x + Math.sign(found.point.x - held.x) * DRAG_START_PX,
    y: held.y + Math.sign(found.point.y - held.y) * DRAG_START_PX,
  };
  if (ctx.speed === 'instant') await ctx.page.mouse.move(lifted.x, lifted.y);
  else await walkCursorTo(lifted, ctx);
  ctx.setMousePosition(lifted);

  let drop = found;
  /** Where the drop is now: measured, or else moved by what the page has scrolled. */
  const findAgain = async (scrolled: Point) => {
    const box = (await measure(locator)) ?? {
      ...drop.box,
      x: drop.box.x - scrolled.x,
      y: drop.box.y - scrolled.y,
    };
    drop = await ontoElement(locator, { box, point: reproject(drop.point, drop.box, box) });
  };

  if (await scrollPanelsTo(locator, ctx)) await findAgain({ x: 0, y: 0 });
  if (viewport && !isOnScreen(drop.point)) {
    const { x, y } = drop.point;
    const before = await readScroll(ctx.page);
    if (y < 0 || y > viewport.height) {
      await executeScroll({ by: y - viewport.height / 2 }, ctx, {});
    }
    if (x < 0 || x > viewport.width) {
      await executeScroll({ by: x - viewport.width / 2 }, ctx, { axis: 'x' });
    }
    const after = await readScroll(ctx.page);
    await findAgain({ x: after.x - before.x, y: after.y - before.y });
  }
  if (!isOnScreen(drop.point) || (await findHidingPanel(locator))) {
    throw new Error(
      `Cannot drag: the drop target could not be brought into view (target: ${describeTarget(target)})`,
    );
  }
  return drop;
}

/** Past the few pixels a browser, or a drag library, takes for a shaky click. */
const DRAG_START_PX = 12;

/**
 * Releases the button of a drag that cannot go on. Off the page, where nothing
 * takes the drop, and where letting go does not add up to a click on whatever
 * was grabbed. Failing here would hide what went wrong in the first place.
 */
async function letGo(ctx: MouseContext): Promise<void> {
  const { mouse } = ctx.page;
  const at = ctx.getMousePosition();
  try {
    await mouse.move(-1, -1);
    await mouse.up();
    await mouse.move(at.x, at.y);
  } catch {
    // The page is gone, and the button with it.
  }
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

/**
 * Where a plain `locator.click()` is about to land, for the caller to know
 * afterwards. Has to be found out before: the click may navigate away or
 * remove the element. Playwright scrolls an element into view before clicking
 * it, so that has to happen before as well, or the answer is a place that is
 * not on the screen. `null` when there is nothing to measure yet.
 */
export async function locateInstantClick(locator: Locator): Promise<Point | null> {
  const box = await locator.boundingBox();
  if (!box) return null;
  const aim = { box, point: centerOf(box) };
  const spot = await inspectSpot(locator, aim);
  if (spot?.isOnElement !== false) return spot?.point ?? aim.point;
  return (await scrollSpotIntoView(locator, aim)).point;
}

/** What was being done, for an error to say. */
type PointerAction = 'click' | 'hover' | 'drag' | 'move';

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
  action: PointerAction,
): Promise<{ point: Point; box: BoundingBox | null }> {
  if (isPoint(target)) return { point: target, box: null };
  const box = await readBoxWithAutoScroll(target, ctx, action);
  return pickAim(toLocator(target, ctx), box, ctx);
}

/** Like {@link resolveTargetPointAndBox}, for an element, leaving the page where it is. */
async function aimAt(
  target: Locator | string,
  ctx: MouseContext,
  action: PointerAction,
): Promise<Aim> {
  return pickAim(toLocator(target, ctx), await readBox(target, ctx, action), ctx);
}

/** Picks the spot of an element to aim at, on the element itself — see {@link inspectSpot}. */
export async function pickAim(locator: Locator, box: BoundingBox, ctx: MouseContext): Promise<Aim> {
  const point = pickClickPoint(box, ctx.rng, ctx.personality.mouse.clickSpread);
  return ontoElement(locator, { box, point });
}

/** The same aim, moved onto the element if the spot was beside it. */
export async function ontoElement(locator: Locator, aim: Aim): Promise<Aim> {
  const spot = await inspectSpot(locator, aim);
  return spot ? { box: aim.box, point: spot.point } : aim;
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
 * `scrollIntoViewIfNeeded` snap in `'instant'`. See {@link bringIntoView}.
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
  action: PointerAction,
  options: { readonly waitForVisible: boolean } = { waitForVisible: true },
): Promise<BoundingBox> {
  const locator = toLocator(target, ctx);
  let box: BoundingBox | null = await readBox(target, ctx, action, options);

  if (ctx.speed === 'instant') {
    const viewport = await readViewport(ctx);
    if (!viewport || isBoxCenterInViewport(box, viewport)) return box;
    await locator.scrollIntoViewIfNeeded();
    box = await locator.boundingBox();
  } else {
    box = await bringIntoView(locator, box, ctx);
  }
  if (!box) {
    throw new Error(
      `Cannot ${action}: element disappeared after scrolling into view (target: ${describeTarget(target)})`,
    );
  }
  return box;
}

/**
 * Scrolls until an element is on screen, the way a person would, and returns
 * where it is then, or `null` if it went away. An element that is on screen
 * already stays where it is.
 *
 * The panels it is inside of come first. Often that is all it takes, and the
 * page does not have to move.
 */
async function bringIntoView(
  locator: Locator,
  box: BoundingBox,
  ctx: MouseContext,
): Promise<BoundingBox | null> {
  let current = (await scrollPanelsTo(locator, ctx)) ? await measure(locator) : box;
  // Playwright returns null from `viewportSize()` when no explicit viewport
  // is set (rare — requires omitting `viewport` from newContext options).
  // There is nothing to compare against then, so the page stays put.
  const viewport = await readViewport(ctx);
  if (!viewport) return current;
  for (const axis of ['y', 'x'] as const) {
    if (!current || isBoxCenterOnAxis(current, viewport, axis)) continue;
    // `block: 'center'` lands the target in the middle of the viewport, which
    // is what real users do when they're about to interact with something —
    // they scroll until they can comfortably see it, not until it just barely
    // peeks past the edge. `'nearest'` would feel robotic: minimum-scroll
    // places the element right at the viewport boundary, which no human
    // reaches for.
    await executeScroll(locator, ctx, { axis, block: 'center' });
    current = await measure(locator);
  }
  return current;
}

/** More panels inside one another than any page has. */
const MAX_PANELS = 8;

/**
 * Scrolls every panel that hides an element until it shows, from the inside
 * out, and says whether there were any. The panel is brought on screen first,
 * so that its scrolling can be seen.
 *
 * Drawn from the side stream: it comes on top of what the action itself draws.
 */
async function scrollPanelsTo(locator: Locator, ctx: MouseContext): Promise<boolean> {
  const aside = { ...ctx, rng: ctx.sideRng };
  let hiding = await findHidingPanel(locator);
  if (!hiding) return false;

  const viewport = await readViewport(ctx);
  const panelBox = hiding.isDocument ? null : await measure(hiding.panel);
  if (viewport && panelBox && !isBoxCenterInViewport(panelBox, viewport)) {
    await executeScroll(hiding.panel, aside, { block: 'center' });
  }
  for (let panels = 0; hiding && panels < MAX_PANELS; panels++) {
    const { panel, axis, by, isDocument } = hiding;
    // A document is measured from its own top, which moves as it is scrolled.
    await executeScroll(isDocument ? { by } : locator, aside, {
      within: panel,
      axis,
      block: 'center',
    });
    hiding = await findHidingPanel(locator, hiding.order);
  }
  return true;
}

/** The first half of {@link readBoxWithAutoScroll}: wait and measure, without scrolling. */
async function readBox(
  target: Locator | string,
  ctx: MouseContext,
  action: PointerAction,
  options: { readonly waitForVisible: boolean } = { waitForVisible: true },
): Promise<BoundingBox> {
  const locator = toLocator(target, ctx);
  if (options.waitForVisible) await locator.waitFor({ state: 'visible' });
  const box = await locator.boundingBox();
  if (!box) {
    throw new Error(
      `Cannot ${action}: element not found or has no bounding box (target: ${describeTarget(target)})`,
    );
  }
  return box;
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
const MAX_REAIMS = 3;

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
 * `travel` is how the pointer gets there: a walk for the cursor, and only the
 * time it takes for a finger.
 *
 * Each correction is reported through `ctx.onTargetShift`. On a page that
 * holds still this costs one extra measurement. Corrections are drawn from a
 * stream of their own, so a seeded run does the same after them as without.
 */
export async function followTarget(
  locator: Locator,
  aim: Aim,
  ctx: MouseContext,
  travel: (to: Point, ctx: MouseContext) => Promise<void> = walkCursorTo,
): Promise<Aim> {
  const aside = { ...ctx, rng: ctx.reaimRng };
  let current = aim;
  for (let reaims = 0; reaims < MAX_REAIMS; reaims++) {
    const look = await lookAgain(locator, current, ctx);
    current = look.aim;
    if (!look.hasShifted) return current;

    // A shift can push the target out of view altogether.
    const shown = await bringIntoView(locator, current.box, aside);
    if (shown && shown !== current.box) {
      const point = reproject(current.point, current.box, shown);
      current = await ontoElement(locator, { box: shown, point });
    }

    await travel(current.point, aside);
    ctx.setMousePosition(current.point);

    const settleMs = computeDwellTime(
      ctx.personality.dwell.preClickMs,
      ctx.personality.dwell.preClickJitter,
      ctx.personality,
      ctx.speed,
      aside.rng,
    );
    if (settleMs > 0) await sleep(settleMs);
  }
  return current;
}

/**
 * Measures the target again. If it is no longer under the spot that was aimed
 * at, reports the shift and returns the corrected aim.
 *
 * A target that moved and is still under that spot has not shifted: pressing
 * there presses it, for a person as well. That is every button that lifts a
 * few pixels when the cursor reaches it, and there is nothing to correct.
 *
 * One that currently has no box is left for the action's own actionability
 * wait to sort out, rather than guessed at here.
 */
export async function lookAgain(
  locator: Locator,
  aim: Aim,
  ctx: MouseContext,
): Promise<{ readonly aim: Aim; readonly hasShifted: boolean }> {
  const box = await measure(locator);
  if (!box) return { aim, hasShifted: false };
  const moved = reproject(aim.point, aim.box, box);
  const dx = moved.x - aim.point.x;
  const dy = moved.y - aim.point.y;
  if (Math.hypot(dx, dy) < TARGET_SHIFT_TOLERANCE_PX) return { aim, hasShifted: false };

  if (isInside(aim.point, box)) {
    const held = await ontoElement(locator, { box, point: aim.point });
    if (distanceBetween(held.point, aim.point) < TARGET_SHIFT_TOLERANCE_PX) {
      return { aim: held, hasShifted: false };
    }
  }

  // Instant mode has no approach to be overtaken during, so there is no news in it.
  if (ctx.speed !== 'instant') {
    ctx.onTargetShift?.({ dx: roundToHundredths(dx), dy: roundToHundredths(dy) });
  }
  return { aim: await ontoElement(locator, { box, point: moved }), hasShifted: true };
}

/** The element's box right now, or `null`. Never waits for one: see {@link LOOK_TIMEOUT_MS}. */
async function measure(locator: Locator): Promise<BoundingBox | null> {
  return locator.boundingBox({ timeout: LOOK_TIMEOUT_MS }).catch(() => null);
}

/** An aim the pointer is resting on, ready for Playwright to act at. */
export interface Rested extends Aim {
  /** The spot, as the `position` option of `locator.click()` / `locator.hover()`. */
  readonly position: Point;
  /** Something is on top of it, so Playwright will wait, and scroll, before it acts. */
  readonly isCovered: boolean;
  /** See {@link Spot.isEmbedded}. */
  readonly isEmbedded: boolean;
}

/**
 * The last step before Playwright takes over: makes sure the spot can be seen.
 * An element inside a panel can be in the viewport by its coordinates and
 * scrolled out of the panel. Playwright would scroll it into view as part of
 * the action, leaving the cursor behind; doing it first lets the cursor go to
 * where the action will be.
 */
export async function restOn(locator: Locator, aim: Aim, ctx: MouseContext): Promise<Rested> {
  let box = aim.box;
  let spot = await inspectSpot(locator, aim);
  const viewport = await readViewport(ctx);
  if (spot && !(spot.isOnElement && (!viewport || isInViewport(spot.point, viewport)))) {
    const shown = await scrollSpotIntoView(locator, { box, point: spot.point });
    box = shown.box;
    spot = await inspectSpot(locator, shown);
  }
  if (!spot) {
    // Gone since a moment ago. The action will wait for it, or say so.
    const position = { x: aim.point.x - aim.box.x, y: aim.point.y - aim.box.y };
    return { ...aim, position, isCovered: true, isEmbedded: false };
  }

  const { point, position, isCovered, isEmbedded } = spot;
  if (distanceBetween(point, ctx.getMousePosition()) >= TARGET_SHIFT_TOLERANCE_PX) {
    // In instant mode the action itself is what brings the cursor over, and a
    // finger is not on the glass yet.
    if (ctx.speed !== 'instant' && !ctx.touch) await walkCursorTo(point, ctx, ctx.reaimRng);
    ctx.setMousePosition(point);
  }
  return { box, point, position, isCovered, isEmbedded };
}

/** Scrolls an element into view the way Playwright would, and finds the spot again. */
async function scrollSpotIntoView(locator: Locator, aim: Aim): Promise<Aim> {
  await locator.scrollIntoViewIfNeeded({ timeout: LOOK_TIMEOUT_MS }).catch(() => undefined);
  const box = await measure(locator);
  if (!box) return aim;
  return ontoElement(locator, { box, point: reproject(aim.point, aim.box, box) });
}

/** `locator.hover()` at the spot the cursor is resting on, and where that left it. */
async function hoverSpot(locator: Locator, aim: Aim, ctx: MouseContext): Promise<Aim> {
  const rested = await restOn(locator, aim, ctx);
  await locator.hover({ position: rested.position });
  if (!rested.isCovered) return rested;
  return { box: rested.box, point: await catchUp(locator, rested, ctx) };
}

/**
 * Finds the cursor after an action that Playwright may have scrolled for. The
 * action landed on the same spot of the element, wherever that is by now.
 */
export async function catchUp(locator: Locator, aim: Aim, ctx: MouseContext): Promise<Point> {
  const box = await measure(locator);
  const point = box ? reproject(aim.point, aim.box, box) : aim.point;
  ctx.setMousePosition(point);
  return point;
}

/**
 * Carries a point from one measurement of an element to the next: the same
 * fraction of the way across the box. For a box that only moved this is a
 * plain translation; for one that also resized it keeps the point inside.
 */
function reproject(point: Point, from: BoundingBox, to: BoundingBox): Point {
  const fx = from.width > 0 ? (point.x - from.x) / from.width : 0.5;
  const fy = from.height > 0 ? (point.y - from.y) / from.height : 0.5;
  return { x: to.x + fx * to.width, y: to.y + fy * to.height };
}

export function centerOf(box: BoundingBox): Point {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

function distanceBetween(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function isInside(point: Point, box: BoundingBox): boolean {
  return (
    point.x >= box.x &&
    point.x <= box.x + box.width &&
    point.y >= box.y &&
    point.y <= box.y + box.height
  );
}

export function isInViewport(
  point: Point,
  viewport: { readonly width: number; readonly height: number },
): boolean {
  return isInside(point, { x: 0, y: 0, ...viewport });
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
function isBoxCenterInViewport(
  box: BoundingBox,
  viewport: { readonly width: number; readonly height: number },
): boolean {
  return isBoxCenterOnAxis(box, viewport, 'x') && isBoxCenterOnAxis(box, viewport, 'y');
}

/** {@link isBoxCenterInViewport}, one axis at a time. */
function isBoxCenterOnAxis(
  box: BoundingBox,
  viewport: { readonly width: number; readonly height: number },
  axis: 'x' | 'y',
): boolean {
  const at = centerOf(box)[axis];
  return at >= 0 && at <= (axis === 'x' ? viewport.width : viewport.height);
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
 * The size of what is on screen, in the pixels everything else is measured in.
 *
 * A phone page without a viewport meta tag is laid out wider than the phone
 * and zoomed out to fit, so there it is not the size the context was created
 * with. `null` when the context has none (`viewport: null`): with no size to
 * compare against, nothing is scrolled to.
 */
export async function readViewport(
  ctx: MouseContext,
): Promise<{ readonly width: number; readonly height: number } | null> {
  if (!ctx.touch) return ctx.page.viewportSize();
  return ctx.page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
}

/** Both axes, for a drop target that has to be scrolled to with the button held. */
async function readScroll(page: Page): Promise<Point> {
  return page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
}

/**
 * Safety margin (in CSS pixels) between the predicted drag-curve bounds
 * and the viewport edge. Small enough that the pre-scroll stays close to
 * "the minimum needed," large enough that micro-jitter or rounding doesn't
 * still push the curve past the edge.
 */
const CURVE_VIEWPORT_MARGIN = 20;

/**
 * How far to scroll before a drag (positive = down) so that both of its ends
 * are on screen, whole. With a `curvature`, also so that the curve between two
 * elements has room; `null` is the straight line of instant mode.
 *
 * Returns `0` when there is nothing to do, and also when the ends are too far
 * apart to be seen together: then the drag starts from here, and the drop
 * target is scrolled to once the source is in hand.
 */
function computeDragScrollDelta(
  from: DragEnd,
  to: Aim,
  viewport: { readonly width: number; readonly height: number },
  curvature: number | null,
): number {
  const areBothInView = isInViewport(from.point, viewport) && isInViewport(to.point, viewport);
  if (areBothInView && (curvature === null || !from.box)) return 0;

  const wanted = computeCurveScrollDelta(from.point, to.point, viewport, curvature ?? 0);
  if (areBothInView && wanted === 0) return 0;

  // Room for the curve is worth having, and not worth losing sight of an end
  // for. All of both elements if they fit, or else the two spots.
  const aimedAt = ({ point }: Aim | { readonly point: Point }) => ({ y: point.y, height: 0 });
  const ranges = [
    [from.box ?? aimedAt(from), to.box],
    [aimedAt(from), aimedAt(to)],
  ].map((ends) => ({
    least:
      Math.max(...ends.map(({ y, height }) => y + height)) +
      CURVE_VIEWPORT_MARGIN -
      viewport.height,
    most: Math.min(...ends.map(({ y }) => y)) - CURVE_VIEWPORT_MARGIN,
  }));
  const range = ranges.find(({ least, most }) => least <= most);
  return range ? clamp(wanted, range.least, range.most) : 0;
}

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
  viewport: { readonly width: number; readonly height: number },
  curvature: number,
): number {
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

  const viewport = await readViewport(ctx);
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
function pickClickPoint(box: BoundingBox, rng: Rng, clickSpread: number): Point {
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
