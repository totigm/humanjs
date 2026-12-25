import type { Personality, Point, Rng } from '@humanjs/core';
import type { Speed } from '../index';
import { createPacer, sleep, speedModeFactor } from '../internal/timing';
import { MAX_ARRIVAL_MS, type Turns } from '../internal/turns';
import type { TouchGestures } from './gestures';

/** An on-screen rectangle, in viewport coordinates (CSS pixels). */
export interface SwipeArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Everything a swipe-driven scroll needs. */
export interface SwipeScrollArgs {
  readonly gestures: TouchGestures;
  /** Where the finger may travel: the viewport, or a scrollable container's box. */
  readonly area: SwipeArea;
  readonly axis: 'x' | 'y';
  /** Set when pictures are being taken of what the finger moves. */
  readonly turns?: Turns;
  /** Reads the current scroll position on the axis. */
  readonly readPosition: () => Promise<number>;
  /** The scroll position to end at. */
  readonly to: number;
  /** The furthest the surface can scroll — bounds the overshoot. */
  readonly max: number;
  readonly personality: Personality;
  readonly rng: Rng;
  readonly speed: Speed;
  /** Force (or forbid) an overshoot; unset lets the personality roll for it. */
  readonly overshoot?: boolean;
  /** `false` keeps the gaps between strokes to the bare repositioning beat. */
  readonly withPauses?: boolean;
}

/**
 * How far a finger has to move before the browser decides the gesture is a
 * scroll and not a tap. That first stretch moves nothing, so a stroke has to
 * be this much longer than the distance it should scroll. Chromium uses 15
 * CSS pixels on a page at scale 1, and more on one that is zoomed out; the
 * real value is measured from the first stroke and used from then on.
 */
const INITIAL_TOUCH_SLOP_PX = 15;

/** A slop reading outside this range is a measurement gone wrong, not a slop. */
const MAX_PLAUSIBLE_SLOP_PX = 80;

/** Close enough: scroll positions are fractional on high-density screens. */
const POSITION_TOLERANCE_PX = 2;

/** Target spacing of `touchmove` events — one per display frame. */
const FRAME_MS = 16;

/**
 * How long the finger rests at the end of a stroke before lifting. A finger
 * that is still moving when it leaves the glass throws the page — a fling
 * whose length depends on the browser's physics and on timing noise.
 * Stopping first means the page moves exactly as far as the finger did, the
 * same distance on every run. Not scaled by speed: it is what makes the
 * result exact, not a pacing choice.
 */
const REST_BEFORE_LIFT_MS = 60;

/** One frame for the compositor to commit the scroll before it is read back. */
const SETTLE_AFTER_LIFT_MS = 40;

/**
 * After a stroke, the page counts as at rest once its position has held for
 * this many reads in a row, this far apart. Resting before the lift keeps
 * the browser from flinging on current Chromium, but older builds (131, at
 * the Playwright 1.49 floor) still sometimes throw the page a few hundred
 * pixels after a quick stroke. Measuring mid-fling would steer the next
 * stroke by a stale position and stop with the page still moving.
 */
const STILL_READS = 3;
const STILL_POLL_MS = 32;

/** Stop waiting for a page that never settles (an animation, a ticker). */
const MAX_SETTLE_MS = 1500;

/** A stroke shorter than this cannot be told apart from a tap. */
const MIN_STROKE_ROOM_PX = 24;

/** How much further a stroke reaches after one that moved nothing. */
const SLOP_STEP_PX = 6;

/** Strokes in a row that fail to move the page before giving up on it. */
const MAX_STALLED_STROKES = 2;

/**
 * Scrolls by swiping: finger down, drag, rest, lift — as many strokes as the
 * distance needs, measuring where the page actually ended up after each one
 * and aiming the next from there.
 *
 * Finger travel and scroll distance are never equal (the first few pixels
 * are spent telling the browser this is a scroll), so the page position is
 * read back rather than assumed. The loop ends when the position is within
 * {@link POSITION_TOLERANCE_PX} of the goal, or when the page stops
 * responding to swipes — a surface a finger cannot scroll is left where it
 * is rather than moved some other way.
 *
 * Returns `false` without touching anything when the area is too small to
 * swipe in, so the caller can use another method.
 */
export async function swipeScroll(args: SwipeScrollArgs): Promise<boolean> {
  const { area, axis, rng, personality } = args;
  const profile = personality.scroll;
  const pace = personality.speed * speedModeFactor(args.speed);
  const lane = usableLane(area, axis);
  if (lane.end - lane.start < INITIAL_TOUCH_SLOP_PX + MIN_STROKE_ROOM_PX) return false;

  const from = await args.readPosition();
  const distance = args.to - from;
  const wantsOvershoot = args.overshoot ?? rng.next() < profile.overshootProbability;
  const overshootBy = wantsOvershoot ? clamp(profile.overshootRatio, 0, 0.5) * distance : 0;
  const goals =
    overshootBy !== 0 ? [clamp(args.to + overshootBy, 0, args.max), args.to] : [args.to];

  let slop = INITIAL_TOUCH_SLOP_PX;
  // Which side of the surface the thumb is on. Flipped when a stroke moves
  // nothing — the finger may have been over something that keeps touches
  // for itself (a carousel, a map), and the other side may not be.
  let side = 0;

  for (const [phase, goal] of goals.entries()) {
    if (phase > 0) {
      // "Went too far" — the beat before correcting back.
      await sleep(jitter(profile.pauseMs * 2.5, profile.pauseMsJitter, rng) * pace);
    }

    const longestStroke = (lane.end - lane.start) * 0.55 - slop;
    const budget =
      Math.ceil(Math.abs(goal - (await args.readPosition())) / Math.max(1, longestStroke)) + 6;
    let stalled = 0;
    let isFirstStroke = true;

    for (let stroke = 0; stroke < budget; stroke++) {
      const position = await args.readPosition();
      const remaining = goal - position;
      if (Math.abs(remaining) <= POSITION_TOLERANCE_PX) break;

      if (!isFirstStroke) {
        // Lift, bring the thumb back, go again — and sometimes linger.
        let gapMs = jitter(profile.pauseMs, profile.pauseMsJitter, rng);
        if (args.withPauses !== false && rng.next() < profile.pauseProbability) {
          gapMs += jitter(profile.pauseMs * 2, profile.pauseMsJitter, rng);
        }
        await sleep(gapMs * pace);
      }
      isFirstStroke = false;

      const room = (lane.end - lane.start) * rng.nextFloat(0.55, 0.8);
      const content = Math.min(Math.abs(remaining), Math.max(1, room - slop));
      const travel = content + slop;
      const durationMs = Math.max(
        60,
        jitter(
          (content / 1000) * profile.segmentsPerKpx * profile.segmentDelayMs,
          profile.segmentDelayJitter,
          rng,
        ) * pace,
      );
      // Content moves with the finger: to scroll further along the axis the
      // finger travels back toward the start of it.
      const direction = remaining > 0 ? -1 : 1;
      const stroke = {
        from: strokeStart(area, lane, axis, direction, travel, side, rng),
        axis,
        travel: travel * direction,
        durationMs,
        drift: rng.nextFloat(-6, 6),
      };
      await strokeOnce(args.gestures, stroke, args.turns);

      const { position: after, coasted } = await readAtRest(args.readPosition);
      const moved = Math.abs(after - position);
      if (moved < 0.5) {
        // Nothing moved: either the surface cannot go further, or the stroke
        // never got past the slop — which proves the slop is at least this
        // long. Reach further next time, from the other side of the thumb.
        stalled += 1;
        slop = Math.min(MAX_PLAUSIBLE_SLOP_PX, Math.max(slop, travel) + SLOP_STEP_PX);
        side = side === 0 ? 1 : 0;
        if (stalled >= MAX_STALLED_STROKES) break;
        continue;
      }
      stalled = 0;
      // A page that kept going after the lift was flung, so the distance says
      // nothing about the slop. Only a stroke that stopped with the finger
      // measures it.
      if (!coasted) {
        const observedSlop = travel - moved;
        if (observedSlop >= 0 && observedSlop <= MAX_PLAUSIBLE_SLOP_PX) slop = observedSlop;
      }
    }
  }
  return true;
}

/**
 * The scroll position once the page has stopped moving after a stroke, and
 * whether it was still moving when first read (`coasted`).
 */
async function readAtRest(
  readPosition: () => Promise<number>,
): Promise<{ position: number; coasted: boolean }> {
  await sleep(SETTLE_AFTER_LIFT_MS);
  const first = await readPosition();
  let last = first;
  let still = 0;
  for (let waited = 0; still < STILL_READS && waited < MAX_SETTLE_MS; waited += STILL_POLL_MS) {
    await sleep(STILL_POLL_MS);
    const now = await readPosition();
    still = Math.abs(now - last) < 0.5 ? still + 1 : 0;
    last = now;
  }
  return { position: last, coasted: Math.abs(last - first) >= 1 };
}

/** One continuous contact: down, slide along the axis, rest, lift. */
interface Stroke {
  readonly from: Point;
  readonly axis: 'x' | 'y';
  /** Signed finger travel along the axis. */
  readonly travel: number;
  readonly durationMs: number;
  /** Sideways wander across the stroke, in pixels — a thumb moves in an arc. */
  readonly drift: number;
}

async function strokeOnce(gestures: TouchGestures, stroke: Stroke, turns?: Turns): Promise<void> {
  const steps = Math.max(6, Math.round(stroke.durationMs / FRAME_MS));
  const stepMs = stroke.durationMs / steps;
  await gestures.down(stroke.from);
  let at = stroke.from;
  const slideTo = async (step: number) => {
    // Ease in and out: the finger starts from rest and comes back to rest.
    const progress = (1 - Math.cos((step / steps) * Math.PI)) / 2;
    const along = stroke.travel * progress;
    const across = stroke.drift * progress;
    at =
      stroke.axis === 'y'
        ? { x: stroke.from.x + across, y: stroke.from.y + along }
        : { x: stroke.from.x + along, y: stroke.from.y + across };
    await gestures.move(at);
  };
  try {
    if (turns) {
      // Straight to where the finger would be by the time it is its turn. A
      // move takes the browser a frame, and then there is the wait.
      const everyMs = FRAME_MS + stepMs;
      const pace = createPacer(MAX_ARRIVAL_MS);
      let step = 0;
      while (step < steps) {
        await pace(everyMs);
        await turns.step(async () => {
          do step++;
          while (step < steps && pace.isDue(everyMs));
          await slideTo(step);
          return true;
        });
      }
    } else {
      for (let step = 1; step <= steps; step++) {
        await slideTo(step);
        await sleep(stepMs);
      }
    }
    // The finger rests where it stopped, and keeps reporting that it is
    // there. A silent pause is not enough on Chromium 131: it estimates the
    // lift velocity from the last moves it saw, so a short quick stroke
    // still flings unless the stationary frames come through too.
    for (let rested = 0; rested < REST_BEFORE_LIFT_MS; rested += FRAME_MS) {
      await gestures.move(at);
      await sleep(FRAME_MS);
    }
  } catch (error) {
    await gestures.cancel();
    throw error;
  }
  await gestures.up();
}

/**
 * The stretch of the area, along the scroll axis, a thumb would use: clear of
 * the edges, where system gestures and browser chrome live on a real device.
 */
function usableLane(area: SwipeArea, axis: 'x' | 'y'): { start: number; end: number } {
  const origin = axis === 'y' ? area.y : area.x;
  const length = axis === 'y' ? area.height : area.width;
  const inset = Math.min(length * 0.12, 72);
  return { start: origin + inset, end: origin + length - inset };
}

/**
 * Where the finger lands for a stroke. Along the axis it starts at the far
 * end of the lane from where it is headed, so the whole stroke fits; across
 * it, off-center toward one side — where a thumb reaches from.
 */
function strokeStart(
  area: SwipeArea,
  lane: { start: number; end: number },
  axis: 'x' | 'y',
  direction: -1 | 1,
  travel: number,
  side: number,
  rng: Rng,
): Point {
  const slack = Math.max(0, lane.end - lane.start - travel);
  const offset = slack * rng.nextFloat(0, 0.35);
  const along = direction < 0 ? lane.end - offset : lane.start + offset;
  const crossOrigin = axis === 'y' ? area.x : area.y;
  const crossLength = axis === 'y' ? area.width : area.height;
  const fraction = side === 0 ? rng.nextFloat(0.58, 0.78) : rng.nextFloat(0.22, 0.42);
  const across = crossOrigin + crossLength * fraction;
  return axis === 'y' ? { x: across, y: along } : { x: along, y: across };
}

function jitter(base: number, ratio: number, rng: Rng): number {
  if (ratio <= 0) return Math.max(0, base);
  return Math.max(0, base * (1 + rng.nextFloat(-ratio, ratio)));
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
