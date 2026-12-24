import { bezierPath, humanizePath, type Point } from '@humanjs/core';
import type { Locator, Page } from 'playwright';
import { computeTravelTime } from '../internal/mouse-walk';
import { computeDwellTime, sleep, speedModeFactor } from '../internal/timing';
import {
  type Aim,
  type ClickOptions,
  type ClickResult,
  type DragResult,
  executeDrag,
  type HoverResult,
  isBoxCenterInViewport,
  isPoint,
  MAX_REAIMS,
  type MouseContext,
  type MouseTarget,
  type MoveResult,
  pickClickPoint,
  positionWithin,
  readBoxWithAutoScroll,
  readScrollY,
  remeasure,
  reproject,
  resolveTargetPointAndBox,
  type TouchPointer,
  toLocator,
} from '../mouse';
import { executeScroll } from '../scroll';
import { openTouchGestures, type TouchGestures } from './gestures';

export type { TouchGestures } from './gestures';

/**
 * The pointer primitives as a finger on a touch screen performs them.
 *
 * What changes from the mouse, and why:
 *
 *  - **There is no approach.** A finger is not on the glass between
 *    contacts, so nothing travels across the page and no pointer events fire
 *    on the way. The *time* a reach takes is kept — a hand still has to get
 *    there — and so is the beat before pressing.
 *  - **There is no near-miss.** The mouse can wander next to a target and
 *    correct without clicking anything. A finger that lands next to a target
 *    has tapped whatever is there. So it never does.
 *  - **There is no hover.** `hover` and `move` bring the target into view
 *    and rest; they dispatch nothing, because a touch screen has nothing to
 *    dispatch. A page that only reveals something on hover does not reveal
 *    it here — which is the true statement about that page on a phone.
 *  - **Scrolling is a swipe**, and a drag is a finger dragging — see
 *    `../scroll` and {@link executeTouchDrag}.
 *
 * What does not change: every action that lands on an element is committed
 * through its locator (`locator.tap({ position })`), after looking at the
 * element again and re-aiming if it moved. Same actionability checks as a
 * plain Playwright tap, same errors, same `targetShifts` report. A layout
 * that shifts under a thumb is the classic way to tap the wrong thing on a
 * phone; it is reported here exactly as it is for the cursor.
 *
 * Single taps work on every browser Playwright can give a touch context to.
 * Anything longer than a tap — a swipe, a drag, a double tap that the page
 * sees as one — needs {@link TouchGestures}, which only Chromium has. Without
 * it each primitive does what plain Playwright does on that context, and
 * still checks the element first.
 */
export function createTouchPointer(page: Page): TouchPointer {
  let opened: Promise<TouchGestures | null> | undefined;
  return {
    gestures() {
      opened ??= openTouchGestures(page);
      return opened;
    },
    click: executeTap,
    hover: executeTouchHover,
    approach: executeTouchApproach,
    drag: executeTouchDrag,
    move: executeTouchMove,
  };
}

/** A selector that matches nothing, for asking Playwright a question about the context. */
const TOUCH_PROBE_SELECTOR = 'humanjs-touch-probe';

/** How long the probe waits on a touch context before it gets its answer. */
const TOUCH_PROBE_TIMEOUT_MS = 50;

/**
 * Whether `page` belongs to a touch context — one created with
 * `hasTouch: true`, which is what decides if Playwright will dispatch touch
 * input at all.
 *
 * Playwright has no public way to read a context's options back, and what
 * the page itself reports (`navigator.maxTouchPoints`, `pointer: coarse`)
 * differs by engine and can be true on a touchscreen laptop whose context
 * still refuses taps. So this asks the one thing that knows: a trial tap on
 * a locator that matches nothing. Playwright rejects it immediately when the
 * context has no touch, and otherwise waits for the element until the
 * timeout. Nothing in the page is looked at, scrolled, or touched either way.
 */
export async function isTouchContext(page: Page): Promise<boolean> {
  // A real `Page` always has both; partial mocks in unit tests may not.
  if (typeof page.locator !== 'function' || page.touchscreen === undefined) return false;
  try {
    await page.locator(TOUCH_PROBE_SELECTOR).tap({ trial: true, timeout: TOUCH_PROBE_TIMEOUT_MS });
    return true;
  } catch (error) {
    // Timed out waiting for an element that does not exist: taps are allowed
    // here. Anything else — "The page does not support tap", a closed page —
    // means they are not.
    return error instanceof Error && error.name === 'TimeoutError';
  }
}

/**
 * How long a finger rests on something before dragging it. Touch interfaces
 * tell a drag from a scroll by this pause — sortable lists and drag handles
 * wait a few hundred milliseconds of stillness before they let go of the
 * page — so it is part of the gesture, not pacing, and is not scaled by
 * `speed` or the personality. The personality's own pre-press dwell is added
 * on top.
 */
const TOUCH_DRAG_HOLD_MS = 400;

/** The finger comes to rest before it lets go, so the drop is not a throw. */
const REST_BEFORE_DROP_MS = 60;

/** Target spacing of `touchmove` events while dragging. */
const FRAME_MS = 16;

/**
 * A tap — `click` on a touch pointer.
 *
 * The finger reaches (time, no motion), settles, looks at the target again,
 * and taps through the locator at the spot it picked. `clickCount: 2` is a
 * double tap where the browser turns two taps into a `dblclick`; a right
 * click has no touch equivalent that an emulated screen delivers, so it is
 * the same checked mouse click plain Playwright would send.
 */
async function executeTap(
  target: MouseTarget,
  ctx: MouseContext,
  options: ClickOptions = {},
): Promise<ClickResult> {
  const press: Press = {
    button: options.button ?? 'left',
    double: (options.clickCount ?? 1) > 1,
  };

  if (ctx.speed === 'instant') {
    if (isPoint(target)) {
      await pressAtPoint(target, ctx, press);
      ctx.setMousePosition(target);
      return { target };
    }
    const locator = toLocator(target, ctx);
    // Before the tap: it may navigate away or remove the element.
    const box = await locator.boundingBox();
    await pressOnLocator(locator, ctx, press);
    const center = box ? centerOf(box) : ctx.getMousePosition();
    ctx.setMousePosition(center);
    return { target: center };
  }

  const { point: aimedPoint, box } = await resolveTargetPointAndBox(target, ctx, 'click');
  await reach(aimedPoint, ctx);
  await settle(ctx);

  let landed = aimedPoint;
  if (isPoint(target) || !box) {
    await pressAtPoint(aimedPoint, ctx, press);
  } else {
    const locator = toLocator(target, ctx);
    const aim = await followTarget(locator, { box, point: aimedPoint }, ctx);
    landed = aim.point;
    await pressOnLocator(locator, ctx, press, aim);
  }

  const postActionMs = computeDwellTime(
    ctx.personality.dwell.postActionMs,
    ctx.personality.dwell.postActionJitter,
    ctx.personality,
    ctx.speed,
    ctx.rng,
  );
  if (postActionMs > 0) await sleep(postActionMs);

  return { target: landed };
}

/** What kind of press a `click` call asked for. */
interface Press {
  readonly button: 'left' | 'right' | 'middle';
  readonly double: boolean;
}

/**
 * Dispatches a press on an element, through its locator. With an `aim` the
 * press lands on that exact spot; without one (instant mode) Playwright
 * picks the spot, as it does for a plain `locator.tap()`.
 */
async function pressOnLocator(
  locator: Locator,
  ctx: MouseContext,
  press: Press,
  aim?: Aim,
): Promise<void> {
  const position = aim ? { position: await positionWithin(locator, aim) } : {};

  if (press.button !== 'left') {
    await locator.click({ button: press.button, ...position });
    return;
  }
  if (!press.double) {
    await locator.tap(position);
    return;
  }
  if (!(await ctx.touch?.gestures())) {
    // Two taps here are just two taps: outside Chromium the browser does not
    // turn them into a `dblclick`. Send the double click Playwright would.
    await locator.dblclick(position);
    return;
  }
  await locator.tap(position);
  // The second tap goes to the same pixel, straight away — a double tap is
  // one gesture, and waiting on the element again could outlast the window
  // in which the browser still counts it as one.
  let point = aim?.point;
  if (!point) {
    // Instant mode: Playwright chose the spot — the element's center.
    const box = await locator.boundingBox({ timeout: 1000 }).catch(() => null);
    if (!box) return;
    point = centerOf(box);
  }
  await ctx.page.touchscreen.tap(point.x, point.y);
}

/** Dispatches a press at raw coordinates — no element to check against. */
async function pressAtPoint(point: Point, ctx: MouseContext, press: Press): Promise<void> {
  if (press.button !== 'left') {
    await ctx.page.mouse.click(point.x, point.y, { button: press.button });
    return;
  }
  if (!press.double) {
    await ctx.page.touchscreen.tap(point.x, point.y);
    return;
  }
  if (!(await ctx.touch?.gestures())) {
    await ctx.page.mouse.dblclick(point.x, point.y);
    return;
  }
  await ctx.page.touchscreen.tap(point.x, point.y);
  await ctx.page.touchscreen.tap(point.x, point.y);
}

/**
 * `hover` on a touch pointer: the target is brought into view and looked at
 * for the usual beat. Nothing is dispatched — there is no pointer to rest on
 * it — in either speed.
 */
async function executeTouchHover(
  target: Locator | string,
  ctx: MouseContext,
): Promise<HoverResult> {
  const box = await readBoxWithAutoScroll(target, ctx, 'hover');
  if (ctx.speed === 'instant') {
    const center = centerOf(box);
    ctx.setMousePosition(center);
    return { target: center };
  }
  const point = pickClickPoint(box, ctx.rng, ctx.personality.mouse.clickSpread);
  ctx.setMousePosition(point);
  await settle(ctx);
  return { target: point };
}

/**
 * `move` on a touch pointer: positional, and a finger off the glass has no
 * position the page can see. An element target is still brought into view;
 * the spot is remembered as where the hand is, for the next reach.
 */
async function executeTouchMove(target: MouseTarget, ctx: MouseContext): Promise<MoveResult> {
  const { point } = await resolveTargetPointAndBox(target, ctx, 'move');
  ctx.setMousePosition(point);
  return { target: point };
}

/**
 * The lead-in to `selectOption` / `upload` on a touch pointer: bring the
 * control into view, reach, settle. No checks and no events, same as the
 * mouse's version — the action that follows has its own rules.
 */
async function executeTouchApproach(target: Locator | string, ctx: MouseContext): Promise<void> {
  const box = await readBoxWithAutoScroll(target, ctx, 'hover', { waitForVisible: false });
  await reach(pickClickPoint(box, ctx.rng, ctx.personality.mouse.clickSpread), ctx);
  await settle(ctx);
}

/**
 * A drag with a finger: touch down on `from`, hold, slide to `to`, rest,
 * lift.
 *
 * The page sees real touch input — `touchstart` / `touchmove` / `touchend`
 * and pointer events with `pointerType: 'touch'` — so it responds the way it
 * would on a device: a handle with `touch-action: none` or a sortable list
 * waiting for a long press picks the element up, and anything else lets the
 * page scroll under the finger, as it would under yours.
 *
 * The grab is gated like the mouse's: if `from` is an element it is
 * re-measured after the reach, and a trial tap at the chosen spot has to
 * pass before the finger goes down, so the drag cannot start on whatever is
 * covering it. The drop is not checked, for the same reason as with the
 * mouse — mid-drag, the thing under the finger is the thing being dragged.
 *
 * Needs {@link TouchGestures}. On a browser without them this is the mouse
 * drag, which is what plain Playwright offers there.
 */
async function executeTouchDrag(
  from: MouseTarget,
  to: MouseTarget,
  ctx: MouseContext,
): Promise<DragResult> {
  const gestures = await ctx.touch?.gestures();
  if (!gestures) return executeDrag(from, to, ctx, { withMouse: true });

  // Raw points keep their place relative to the view if resolving an element
  // endpoint scrolled the page — same reasoning as the mouse drag.
  const scrollYBeforeResolve = await readScrollY(ctx.page);
  let { point: fromPoint, box: fromBox } = await resolveTargetPointAndBox(from, ctx, 'drag');
  let { point: toPoint, box: toBox } = await resolveTargetPointAndBox(to, ctx, 'drag');
  const resolveScrollDelta = (await readScrollY(ctx.page)) - scrollYBeforeResolve;
  if (resolveScrollDelta !== 0) {
    if (isPoint(from)) fromPoint = { x: fromPoint.x, y: fromPoint.y - resolveScrollDelta };
    if (isPoint(to)) toPoint = { x: toPoint.x, y: toPoint.y - resolveScrollDelta };
  }

  const instant = ctx.speed === 'instant';
  if (!instant) await reach(fromPoint, ctx);

  if (!isPoint(from) && fromBox) {
    const locator = toLocator(from, ctx);
    const aim = instant
      ? { box: fromBox, point: fromPoint }
      : await followTarget(locator, { box: fromBox, point: fromPoint }, ctx);
    await locator.tap({ trial: true, position: await positionWithin(locator, aim) });
    // The check may have scrolled the element fully into view.
    const checked = await locator.boundingBox();
    fromPoint = checked ? reproject(aim.point, aim.box, checked) : aim.point;
  }

  await gestures.down(fromPoint);
  try {
    const dwellMs = instant
      ? 0
      : computeDwellTime(
          ctx.personality.dwell.preClickMs,
          ctx.personality.dwell.preClickJitter,
          ctx.personality,
          ctx.speed,
          ctx.rng,
        );
    await sleep(TOUCH_DRAG_HOLD_MS + dwellMs);

    // Nothing has been dragged yet, so this is the one moment the drop
    // target can be measured again without mistaking the drag's own reflow
    // for the page moving.
    if (!isPoint(to) && toBox) {
      const refreshed = await remeasure(toLocator(to, ctx), { box: toBox, point: toPoint }, ctx);
      if (refreshed) {
        toPoint = refreshed.point;
        toBox = refreshed.box;
      }
    }

    const path = instant
      ? straightPath(fromPoint, toPoint)
      : humanizePath(
          bezierPath(fromPoint, toPoint, ctx.rng, { curvature: ctx.personality.mouse.curvature }),
          ctx.rng,
        );
    const travelMs = instant ? 0 : computeTravelTime(path, ctx.personality, ctx.speed, ctx.rng);
    await slide(gestures, path, travelMs, ctx.page.viewportSize());
    // End exactly on the drop point, whatever the path's last sample was.
    await gestures.move(toPoint);
    await sleep(REST_BEFORE_DROP_MS);
  } finally {
    await gestures.up();
  }
  ctx.setMousePosition(toPoint);

  if (!instant) {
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

/**
 * Slides a finger that is already down along `path` over `durationMs`.
 * Points are held inside the viewport: a finger cannot leave the screen, and
 * a curve between two points near an edge can.
 */
async function slide(
  gestures: TouchGestures,
  path: readonly Point[],
  durationMs: number,
  viewport: { readonly width: number; readonly height: number } | null,
): Promise<void> {
  // Thin a dense path to about one point per frame; every point is a
  // round-trip to the browser and a `touchmove` in the page.
  const wanted = durationMs > 0 ? Math.max(2, Math.round(durationMs / FRAME_MS)) : path.length;
  const stride = Math.max(1, Math.floor(path.length / wanted));
  const points = path.filter((_, index) => index % stride === 0);
  const stepMs = durationMs > 0 && points.length > 1 ? durationMs / (points.length - 1) : 0;
  for (const [index, point] of points.entries()) {
    await gestures.move(
      viewport
        ? {
            x: Math.max(1, Math.min(viewport.width - 1, point.x)),
            y: Math.max(1, Math.min(viewport.height - 1, point.y)),
          }
        : point,
    );
    if (stepMs > 0 && index < points.length - 1) await sleep(stepMs);
  }
}

/** A few evenly spaced points from `from` to `to` — instant mode's drag. */
function straightPath(from: Point, to: Point): Point[] {
  const steps = 6;
  return Array.from({ length: steps }, (_, index) => {
    const t = (index + 1) / steps;
    return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
  });
}

/**
 * The time it takes a hand to get from where it last was to `point`. The
 * same distance-proportional time the cursor's travel takes, without the
 * travel: nothing is dispatched while it elapses.
 */
async function reach(point: Point, ctx: MouseContext): Promise<void> {
  const from = ctx.getMousePosition();
  const distance = Math.hypot(point.x - from.x, point.y - from.y);
  const baseMs = (distance / 1000) * ctx.personality.mouse.travelTimeMs;
  const jitterMs = baseMs * ctx.personality.mouse.travelTimeJitter;
  const reachMs =
    (baseMs + ctx.rng.nextFloat(-jitterMs, jitterMs)) *
    ctx.personality.speed *
    speedModeFactor(ctx.speed);
  if (reachMs > 0) await sleep(reachMs);
  // As with the cursor: recorded on arrival, before anything that can throw.
  ctx.setMousePosition(point);
}

/** The beat between arriving and pressing. */
async function settle(ctx: MouseContext): Promise<void> {
  const settleMs = computeDwellTime(
    ctx.personality.dwell.preClickMs,
    ctx.personality.dwell.preClickJitter,
    ctx.personality,
    ctx.speed,
    ctx.rng,
  );
  if (settleMs > 0) await sleep(settleMs);
}

/**
 * Looks at the target again after the reach and re-aims if it moved — the
 * touch counterpart of the mouse's follow. There is no cursor to walk over,
 * so a correction is a short second reach and a settle; the shift is
 * reported the same way. On a page that holds still this is one measurement
 * and no randomness.
 */
async function followTarget(locator: Locator, aim: Aim, ctx: MouseContext): Promise<Aim> {
  let current = aim;
  for (let reaims = 0; reaims < MAX_REAIMS; reaims++) {
    const moved = await remeasure(locator, current, ctx);
    if (!moved) return current;
    current = moved;

    const viewport = ctx.page.viewportSize();
    if (viewport && !isBoxCenterInViewport(current.box, viewport)) {
      await executeScroll(locator, ctx, { block: 'center' });
      const scrolled = await locator.boundingBox();
      if (scrolled)
        current = { box: scrolled, point: reproject(current.point, current.box, scrolled) };
    }

    await reach(current.point, ctx);
    await settle(ctx);
  }
  return current;
}

function centerOf(box: {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}): Point {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
