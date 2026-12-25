/**
 * `humanjs demo <url>` — the ten-second look at what the library does.
 *
 * Someone evaluating HumanJS should not have to write code to find out
 * whether the motion is convincing. This drives a real page the way a
 * person would skim it: land, read the heading, scroll in stages, drift
 * the cursor over something clickable.
 *
 * It runs against an arbitrary URL, so every step here is defensive —
 * a page may have no heading, no links, or nothing to scroll. Each step
 * is skipped rather than fatal, because a demo that crashes on someone
 * else's site is worse than one that does slightly less on it.
 */

import type { Human } from '@humanjs/playwright';
import type { Page } from 'playwright';
import type { CliOptions, Viewport } from '../args';
import { errorPageLine, watchAnswers } from '../error-page';
import { PageError } from '../page-error';
import { pageSize } from '../page-size';
import { runSession } from '../session';

/**
 * First of `selectors` that resolves to something visible, returned as a
 * selector string already narrowed to one element.
 *
 * The narrowing is not optional: on a real page `a[href]` matches dozens
 * of elements, and handing that to a primitive trips Playwright's strict
 * mode and hangs until it times out.
 *
 * It has to stay a *string* rather than a `Locator`, though. The recorder
 * serialises a primitive's target with `String()`, so passing a Locator
 * writes `locator('a[href]').first()` into the timeline — which is not a
 * selector, and makes the recording unreplayable. Playwright's `>> nth=0`
 * says the same thing in a form that survives the round trip.
 */
async function firstVisible(page: Page, selectors: readonly string[]): Promise<string | null> {
  for (const selector of selectors) {
    const narrowed = `${selector} >> nth=0`;
    try {
      if (await page.locator(narrowed).isVisible()) return narrowed;
    } catch {
      // An invalid or unsupported selector on an exotic page: try the next.
    }
  }
  return null;
}

/** How many matches of one selector to look at before moving on to the next. */
const HOVER_CANDIDATES = 30;

/**
 * How many on-screen candidates may turn out to be un-hoverable before the
 * search gives up. Each costs a short wait, and a page where six in a row
 * are covered is a page behind a modal — there is nothing to point at.
 */
const HOVER_MISSES = 6;

/** How long the closing hover may wait for its target before it is skipped. */
const HOVER_TIMEOUT_MS = 2000;

/**
 * First element a person looking at the page *right now* could put their
 * cursor on: fully on screen, and actually receiving pointer events there.
 *
 * "The first link in the document" is not that. On most real sites it is a
 * skip-to-content anchor parked off-screen, or a logo in a header that
 * scrolled away three passes ago. Pointing at one of those is not something
 * a visitor does, and a hover that is checked — as humanized hovers are —
 * rightly refuses to.
 *
 * Whether an element can be hovered is Playwright's call, so it is asked
 * directly with a trial hover: every actionability check, no mouse movement.
 * Candidates are filtered to the viewport first, which also keeps the trial
 * from scrolling the page.
 *
 * Returned as a narrowed selector string for the same reason as
 * {@link firstVisible}: it has to survive the trip through a timeline.
 */
async function firstHoverable(page: Page, selectors: readonly string[]): Promise<string | null> {
  const viewport = await pageSize(page).catch(() => null);
  if (!viewport) return null;

  let misses = 0;
  for (const selector of selectors) {
    let count = 0;
    try {
      count = Math.min(await page.locator(selector).count(), HOVER_CANDIDATES);
    } catch {
      continue; // an invalid or unsupported selector on an exotic page
    }

    for (let index = 0; index < count; index += 1) {
      const narrowed = `${selector} >> nth=${index}`;
      const locator = page.locator(narrowed);
      try {
        const box = await locator.boundingBox({ timeout: 300 });
        if (!box || box.width < 1 || box.height < 1) continue;
        const onScreen =
          box.x >= 0 &&
          box.y >= 0 &&
          box.x + box.width <= viewport.width &&
          box.y + box.height <= viewport.height;
        if (!onScreen) continue;

        await locator.hover({ trial: true, timeout: 300 });
        return narrowed;
      } catch {
        // On screen but covered, detached, or still moving.
        misses += 1;
        if (misses >= HOVER_MISSES) return null;
      }
    }
  }
  return null;
}

/**
 * Whether the document is tall enough that scrolling means anything.
 *
 * Measured by comparing the body box to the viewport rather than through
 * `page.evaluate`: the repo's tsconfig carries no DOM lib, so reaching for
 * `document` here would mean widening it for one predicate.
 */
async function isScrollable(page: Page): Promise<boolean> {
  try {
    const viewport = await pageSize(page);
    const box = await page.locator('body').boundingBox();
    return box !== null && box.height > viewport.height + 100;
  } catch {
    return false;
  }
}

/**
 * The shared page tour. Exported so `compare` runs the identical script on
 * both sides — a comparison where the two lanes do different things proves
 * nothing about the motion.
 *
 * For the same reason the tour reports which element it ended up hovering,
 * and can be told which one to hover: the second lane is handed the first
 * lane's pick instead of choosing again from wherever its own scrolling
 * happened to leave the page.
 */
export interface TourOptions {
  /**
   * Runs once the page is up, before any humanized action — where `compare`
   * paints its lane label.
   */
  readonly afterLoad?: (page: Page) => Promise<void>;
  /**
   * The element to hover at the end. Omit to let the tour pick one; pass
   * `null` to skip the hover (a previous run found nothing to point at).
   */
  readonly hoverTarget?: string | null;
}

/** What a tour did that a second, matching tour needs to know. */
export interface TourResult {
  /** The narrowed selector that was hovered, or `null` if nothing was. */
  readonly hoverTarget: string | null;
  /** What the site answered, when it was an error page that got the tour. */
  readonly errorStatus: number | undefined;
}

/**
 * A step that does not work is skipped, and in a page that is gone none does.
 * That is not a tour of a page with nothing on it.
 */
function checkStillOpen(page: Page): void {
  if (page.isClosed()) throw new PageError('The page was closed before the tour was over.');
}

export async function tour(
  human: Human,
  page: Page,
  url: string,
  options: TourOptions = {},
): Promise<TourResult> {
  const answers = watchAnswers(page);
  await human.goto(url);
  const errorStatus = answers.errorStatus();
  if (options.afterLoad) await options.afterLoad(page);
  await human.sleep(600);

  const heading = await firstVisible(page, ['h1', 'h2', 'main p', 'article p', 'p']);
  if (heading) {
    await human.read(heading);
    await human.sleep(300);
  }

  if (await isScrollable(page)) {
    // Three passes rather than one: the pause between them is where the
    // motion reads as a person deciding whether to keep going.
    for (let i = 0; i < 3; i += 1) {
      await human.scroll('natural');
      await human.sleep(500);
    }
  }

  const hoverTarget =
    options.hoverTarget === undefined
      ? await firstHoverable(page, ['a[href]', 'button', '[role="button"]'])
      : options.hoverTarget;
  if (!hoverTarget) {
    checkStillOpen(page);
    return { hoverTarget: null, errorStatus };
  }
  try {
    // The target was there when it was picked, in `compare` by the other lane
    // and seconds ago. A banner that has covered it since is not worth the
    // usual half a minute of waiting, nor the recording. Set for the page
    // because a hover takes no timeout of its own; nothing follows it here.
    page.setDefaultTimeout(HOVER_TIMEOUT_MS);
    // Hover, never click: this runs on someone else's site and must not
    // navigate away, submit anything, or trigger a side effect.
    await human.hover(hoverTarget);
  } catch {
    checkStillOpen(page);
    return { hoverTarget: null, errorStatus };
  }
  await human.sleep(700);
  return { hoverTarget, errorStatus };
}

export async function runDemo(url: string, options: CliOptions): Promise<void> {
  // Opening the browser is not part of the tour, and neither is a download.
  let seconds = 0;
  let errorStatus: number | undefined;
  let size: Viewport = options.viewport;
  const recorded = await runSession(options, `humanjs demo ${url}`, async (human, page) => {
    const startedAt = Date.now();
    ({ errorStatus } = await tour(human, page, url));
    seconds = (Date.now() - startedAt) / 1000;
    size = await pageSize(page);
  });
  if (errorStatus !== undefined) console.log(errorPageLine(errorStatus));
  if (recorded !== null) {
    console.log(`Recorded ${recorded} actions to ${options.record}`);
    return;
  }
  // Without this the command prints nothing at all when it is not
  // recording, which reads as "it did not run" — especially in headless,
  // where there was no window to watch either.
  console.log(`toured ${url} at ${size.width}×${size.height} in ${seconds.toFixed(1)}s`);
}
