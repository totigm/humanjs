/**
 * `humanjs check <url>` — render a page under the accessibility and
 * theming conditions a real user's machine can be in, and report which
 * of them the page actually responds to.
 *
 * Four screenshots on their own are four screenshots someone has to
 * compare by eye. The useful part is the comparison: a condition that
 * renders the same as the baseline is a page that very likely has no
 * branch for it, and that is a finding you can act on.
 *
 * "The same" has to survive a page that moves on its own — a carousel, an
 * animated demo, a ticking counter — or every condition reads as
 * "different" and the report says nothing. So each condition is captured
 * with time held still (CSS animations finished, timers and
 * requestAnimationFrame on a paused clock, caret hidden), the baseline is
 * captured twice to measure whatever still moves, and a condition counts as
 * different only by more than that.
 *
 * The honest exception is reduced motion, which is about motion. A still
 * frame cannot prove that path either way, so this says so instead of
 * implying a verdict it cannot support.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import type { CliOptions } from '../args';
import { launchBrowser } from '../browser';
import type { MediaSettings } from '../media';

/** Where the screenshots land when `--out` is not given. */
export const DEFAULT_OUT_DIR = 'humanjs-check';

/** One rendering condition to capture. */
export interface Condition {
  readonly name: string;
  readonly media: MediaSettings | null;
  /**
   * Whether a still frame can meaningfully show this condition's effect.
   * False for reduced motion: the difference is in movement, not layout.
   */
  readonly visibleInStill: boolean;
}

/**
 * What the baseline is: light, with no accessibility preference set — the
 * state a fresh browser reports. Pinned on the context rather than left to
 * the machine, because a headed Chromium follows the operating system's
 * appearance: on a Mac in dark mode an unpinned baseline is already dark,
 * and every page then appears to have "no branch" for dark.
 *
 * Each condition below changes exactly one of these from there, which is
 * also why there is no separate light condition: light is the baseline.
 */
export const BASELINE_MEDIA = {
  colorScheme: 'light',
  reducedMotion: 'no-preference',
  forcedColors: 'none',
} as const;

export const CONDITIONS: readonly Condition[] = [
  { name: 'baseline', media: null, visibleInStill: true },
  { name: 'dark', media: { colorScheme: 'dark' }, visibleInStill: true },
  { name: 'forced-colors', media: { forcedColors: 'active' }, visibleInStill: true },
  { name: 'reduced-motion', media: { reducedMotion: 'reduce' }, visibleInStill: false },
];

/**
 * Where the clock stands while a condition is captured. Fixed, so a page
 * that prints the date or counts down renders the same text every time.
 */
const FROZEN_AT = Date.UTC(2026, 0, 1);

/**
 * How much page time passes after load before the capture: enough for
 * work a page defers with a timer (a fade-in, a lazy section) to happen,
 * always the same amount, so it happens identically under every condition.
 */
const SETTLE_MS = 3000;

/**
 * Pixels that may differ before a condition counts as rendering
 * differently, on a page that holds perfectly still. Anti-aliasing can
 * shift a handful of edge pixels between two loads of anything.
 */
const STILL_PAGE_TOLERANCE_PX = 16;

/** How two renders compare. `null` pixels: the pages are not the same size. */
export interface Difference {
  readonly differingPixels: number | null;
  readonly totalPixels: number;
}

/**
 * Whether a condition renders differently from the baseline, given how
 * much the baseline differs from itself across two loads (`noise`).
 *
 * A different page size is always a difference — something reflowed. A
 * difference has to clear twice the page's own movement, so the animated
 * corner that shifted between two baseline loads cannot carry a verdict
 * by itself.
 */
export function isDifferent(condition: Difference, noise: Difference): boolean {
  if (condition.differingPixels === null) return true;
  const ownMovement = noise.differingPixels ?? 0;
  return condition.differingPixels > 2 * ownMovement + STILL_PAGE_TOLERANCE_PX;
}

export interface ConditionResult {
  readonly name: string;
  readonly file: string;
  readonly changed: boolean;
  readonly visibleInStill: boolean;
}

/**
 * Renders the per-condition verdict.
 *
 * Kept pure so the wording is testable — this is the output someone acts
 * on, and the reduced-motion caveat is the line most likely to be
 * misread if it drifts.
 */
export function describeResult(result: ConditionResult): string {
  if (result.name === 'baseline') return `  ${result.name.padEnd(14)} ${result.file}`;
  if (!result.visibleInStill) {
    return (
      `  ${result.name.padEnd(14)} ${result.file}\n` +
      '                 a still cannot show this — record under it instead:\n' +
      '                 humanjs demo <url> --reduced-motion --record motion.mp4'
    );
  }
  const verdict = result.changed
    ? 'renders differently from baseline'
    : 'identical to baseline — the page may have no branch for it';
  return `  ${result.name.padEnd(14)} ${result.file}\n                 ${verdict}`;
}

/**
 * Loads the page in a fresh tab under `media` and captures it with time
 * held still. A fresh tab each time, so no state from the previous
 * condition — a scroll position, a dismissed banner — leaks into this one.
 */
async function capture(
  context: BrowserContext,
  url: string,
  media: MediaSettings | null,
): Promise<Buffer> {
  const page = await context.newPage();
  try {
    // Before navigating, so a page that reads the preference once at boot
    // still sees it. The baseline needs nothing: the context carries it.
    if (media) await page.emulateMedia(media);
    // Paused before the first script runs, not after load: a clock that
    // runs in real time until the capture puts every timer-driven element
    // somewhere different on each load.
    // The pause lands a second after install so it is always in the future:
    // the installed clock keeps running in real time until paused, and a
    // pause it has already passed is an error.
    await page.clock.install({ time: FROZEN_AT });
    await page.clock.pauseAt(FROZEN_AT + 1000);
    await page.goto(url, { waitUntil: 'load' });
    await page.clock.runFor(SETTLE_MS);
    return await page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' });
  } finally {
    await page.close();
  }
}

/** The slice of the browser's imaging API {@link compare} uses. */
interface BrowserImaging {
  createImageBitmap(blob: Blob): Promise<{ readonly width: number; readonly height: number }>;
  OffscreenCanvas: new (
    width: number,
    height: number,
  ) => {
    getContext(kind: '2d'): {
      drawImage(image: unknown, x: number, y: number): void;
      getImageData(
        x: number,
        y: number,
        width: number,
        height: number,
      ): { readonly width: number; readonly height: number; readonly data: Uint8ClampedArray };
    } | null;
  };
}

/**
 * Counts the pixels two PNGs disagree on, decoded by the browser already
 * open rather than by an image library this CLI would otherwise not need.
 */
async function compare(page: Page, a: Buffer, b: Buffer): Promise<Difference> {
  return page.evaluate(
    async ([first, second]) => {
      // Runs in the browser. This package compiles without the DOM library,
      // so the two browser globals it needs are named here.
      const browser = globalThis as unknown as BrowserImaging;
      const decode = async (base64: string) => {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const bitmap = await browser.createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = new browser.OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext('2d');
        if (!context) throw new Error('no 2d context to compare screenshots in');
        context.drawImage(bitmap, 0, 0);
        return context.getImageData(0, 0, bitmap.width, bitmap.height);
      };
      const [x, y] = await Promise.all([decode(first), decode(second)]);
      const totalPixels = x.width * x.height;
      if (x.width !== y.width || x.height !== y.height) {
        return { differingPixels: null, totalPixels };
      }
      let differingPixels = 0;
      for (let i = 0; i < x.data.length; i += 4) {
        if (
          x.data[i] !== y.data[i] ||
          x.data[i + 1] !== y.data[i + 1] ||
          x.data[i + 2] !== y.data[i + 2] ||
          x.data[i + 3] !== y.data[i + 3]
        ) {
          differingPixels += 1;
        }
      }
      return { differingPixels, totalPixels };
    },
    [a.toString('base64'), b.toString('base64')] as const,
  );
}

/** The line that says the page moves on its own, or null when it does not. */
export function describeNoise(noise: Difference): string | null {
  if (noise.differingPixels === null) {
    return (
      'The page lays itself out differently on every load, so the verdicts below\n' +
      'only count changes beyond that — treat them with care.'
    );
  }
  if (noise.differingPixels <= STILL_PAGE_TOLERANCE_PX) return null;
  return (
    `Part of the page moves on its own (${noise.differingPixels} px differ between two loads ` +
    'with time held still);\na condition counts as different only by clearly more than that.'
  );
}

export async function runCheck(url: string, options: CliOptions): Promise<void> {
  const outDir = options.outDir ?? DEFAULT_OUT_DIR;
  await mkdir(outDir, { recursive: true });

  const browser = await launchBrowser({ headless: options.headless });
  const results: ConditionResult[] = [];
  let noise: Difference = { differingPixels: 0, totalPixels: 0 };
  try {
    const context = await browser.newContext({ viewport: options.viewport, ...BASELINE_MEDIA });
    if (options.timeoutMs !== undefined) context.setDefaultTimeout(options.timeoutMs);
    // A blank tab to compare screenshots in, kept apart from the page.
    const workbench = await context.newPage();

    let baseline: Buffer | null = null;
    for (const condition of CONDITIONS) {
      const buffer = await capture(context, url, condition.media);
      const file = join(outDir, `${condition.name}.png`);
      await writeFile(file, buffer);

      if (baseline === null) {
        baseline = buffer;
        // The page against itself: whatever still differs is movement the
        // page makes on its own, not a response to any condition.
        noise = await compare(workbench, baseline, await capture(context, url, condition.media));
        results.push({ name: condition.name, file, changed: false, visibleInStill: true });
        continue;
      }

      const difference = await compare(workbench, baseline, buffer);
      results.push({
        name: condition.name,
        file,
        changed: isDifferent(difference, noise),
        visibleInStill: condition.visibleInStill,
      });
    }
  } finally {
    await browser.close();
  }

  console.log(`\nchecked ${url} at ${options.viewport.width}×${options.viewport.height}\n`);
  const noiseLine = describeNoise(noise);
  if (noiseLine) console.log(`${noiseLine}\n`);
  for (const result of results) console.log(describeResult(result));
}
