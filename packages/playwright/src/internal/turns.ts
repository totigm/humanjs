import type { Page } from 'playwright';

/**
 * How long a step waits for the picture being taken, or a picture for the step
 * on its way, at least and at most. A step gives a picture a few times what the
 * last one took: a large lossless one takes half a second, and one that never
 * comes back must be a hitch in the scroll and not the end of it.
 */
const MIN_WAIT_MS = 250;
const MAX_WAIT_MS = 1500;

/**
 * Longest that a step is given to reach the screen. Whoever paces the steps
 * has that much to make up for, on top of what the steps take by themselves.
 */
export const MAX_ARRIVAL_MS = 100;

/** Input that has not moved the page after this many frames is not going to. */
const MAX_ARRIVAL_FRAMES = 3;

/**
 * A page that keeps moving has stopped when it stays where it is for this long.
 * Longer than between two turns of a wheel, however fast the pictures are.
 */
const AT_REST_MS = 100;

/**
 * Keeps what moves a page and the pictures taken of it apart, while frames are
 * being captured.
 *
 * Playwright asks the page how far it is scrolled, and then for a picture of
 * that place. If the page moves in between, the picture is of a place it has
 * left: everything in it is off by the length of the step, what is fixed to
 * the window included, with a blank strip along one edge.
 *
 * Whoever asks first goes first. A step that waited for a picture goes before
 * the next one, so neither can keep the other out. And nobody waits for long:
 * a picture that hangs is not waited for again.
 */
export interface Turns {
  /**
   * Takes a picture while no step is on its way to the screen.
   *
   * A page can also move without being told to here: it was sent somewhere by
   * a link, a key, or the flow itself. Then the picture is taken again. If the
   * page moves during that one too, it keeps moving, and another would be no
   * better: until it stops, `take` runs once and that is the picture.
   */
  picture<T>(take: () => Promise<T>): Promise<T>;
  /**
   * Runs `move` while no picture is being taken. If it says that the page has
   * yet to act on it, as with any input, the next picture is held back until
   * the page has.
   */
  step(move: () => Promise<boolean>): Promise<void>;
}

/** The pages that are being captured. */
const captured = new WeakMap<Page, Turns>();

/** The turns to take on `page`, or `undefined` when no pictures are taken of it. */
export function turnsOf(page: Page): Turns | undefined {
  return captured.get(page);
}

/**
 * Has what HumanJS does to `page` take turns with the pictures, until `end()`.
 *
 * `areNeeded` says whether a step can spoil the pictures of the moment. While it
 * cannot, a step runs at once: the pictures still slow it down, but there is
 * nothing to wait for.
 */
export function startTurns(page: Page, areNeeded = () => true): Turns & { end(): void } {
  let last: Promise<void> = Promise.resolve();
  let pictureMs = 0;
  let keepsMoving = false;
  let movedAt = Number.NEGATIVE_INFINITY;

  /** Waits for whoever is before us, within reason. Returns how to let the next one go. */
  const takeTurn = async (): Promise<() => void> => {
    const before = last;
    let finish = () => {};
    last = new Promise((resolve) => {
      finish = resolve;
    });
    await within(Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, 3 * pictureMs)), before);
    return finish;
  };

  /** Whether the page is somewhere else than it was, and keeps when that was seen. */
  const hasMoved = async (from: Promise<Place | null>): Promise<boolean> => {
    const moved = await hasLeft(page, from);
    if (moved) movedAt = performance.now();
    return moved;
  };

  const turns = {
    async picture<T>(take: () => Promise<T>): Promise<T> {
      const finish = await takeTurn();
      try {
        const startedAt = performance.now();
        if (startedAt - movedAt >= AT_REST_MS) keepsMoving = false;
        const from = readPlace(page);
        const picture = await take();
        pictureMs = performance.now() - startedAt;
        if (!(await hasMoved(from)) || keepsMoving) return picture;

        const fromHere = readPlace(page);
        // One that is off is still better than none.
        const another = await take().catch(() => picture);
        keepsMoving = await hasMoved(fromHere);
        return another;
      } finally {
        finish();
      }
    },
    async step(move: () => Promise<boolean>): Promise<void> {
      if (!areNeeded()) {
        await move();
        return;
      }
      const finish = await takeTurn();
      try {
        // Asked for along with the step, and answered before it can arrive.
        const from = readPlace(page);
        if (await move()) await within(MAX_ARRIVAL_MS, untilItLeaves(page, from));
      } finally {
        finish();
      }
    },
    end(): void {
      if (captured.get(page) === turns) captured.delete(page);
    },
  };
  // With two captures of one page, the steps take turns with the last to start.
  // Those of the other can be off again, but nobody waits for them.
  captured.set(page, turns);
  return turns;
}

/** Waits for `promise`, for `ms` at most. Resolves either way. */
function within(ms: number, promise: Promise<unknown>): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const settle = () => {
      clearTimeout(timer);
      resolve();
    };
    promise.then(settle, settle);
  });
}

/** What of the page is in the window, which is what a screenshot goes by. */
interface Place {
  readonly x: number;
  readonly y: number;
}

/** `null` when the page cannot say, as when it is being left. */
async function readPlace(page: Page): Promise<Place | null> {
  try {
    return await page.evaluate(() => {
      const { pageLeft: x, pageTop: y } = window.visualViewport as VisualViewport;
      return { x, y };
    });
  } catch {
    return null;
  }
}

/** Whether the page is somewhere else than it was. */
async function hasLeft(page: Page, before: Promise<Place | null>): Promise<boolean> {
  let left = false;
  const compare = async () => {
    const [from, to] = await Promise.all([before, readPlace(page)]);
    left = from !== null && to !== null && (from.x !== to.x || from.y !== to.y);
  };
  await within(MAX_ARRIVAL_MS, compare());
  return left;
}

/**
 * Resolves once the page is somewhere else than it was. Input is acknowledged
 * before that: the page moves in the next frame, or in one after it if it is
 * busy. If it does not, it is at its edge, or keeps the input to itself.
 */
async function untilItLeaves(page: Page, before: Promise<Place | null>): Promise<void> {
  const from = await before;
  if (!from) return;
  await page.evaluate(
    ({ x, y, frames }) =>
      new Promise<void>((resolve) => {
        let left = frames;
        const look = () => {
          const { pageLeft, pageTop } = window.visualViewport as VisualViewport;
          if (pageLeft !== x || pageTop !== y || left-- === 0) resolve();
          else requestAnimationFrame(look);
        };
        look();
      }),
    { ...from, frames: MAX_ARRIVAL_FRAMES },
  );
}
