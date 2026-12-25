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
 * captured twice to find whatever still moves, and only the rest of the page
 * is compared.
 *
 * The honest exception is reduced motion, which is about motion. A still
 * frame cannot prove that path either way, so this says so instead of
 * implying a verdict it cannot support.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright';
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
 * Pixels that may differ between two loads of a page that holds perfectly
 * still. Anti-aliasing can shift a handful of edge pixels between two loads of
 * anything.
 */
const STILL_PAGE_TOLERANCE_PX = 16;

/** What a page does on its own, found by loading the baseline more than once. */
export interface Movement {
  /**
   * Pixels that differ between two loads of the baseline. They say nothing
   * about a condition, so they are left out of every comparison. `null` when
   * the two were not even the same size.
   */
  readonly movingPixels: number | null;
  /**
   * Pixels that a third load changed outside of those: something that is in
   * another place every time, like the particles of a background. A condition
   * will change about as many without meaning anything.
   */
  readonly strayPixels: number;
  readonly totalPixels: number;
}

/** What comparing a condition with the baseline says. */
export type Verdict = 'different' | 'same' | 'unknown';

/**
 * What a condition does to the page, given how many of the pixels that hold
 * still it changed. `null` is another page size: something reflowed.
 */
export function judge(changedPixels: number | null, movement: Movement): Verdict {
  const { movingPixels, strayPixels, totalPixels } = movement;
  // Nothing holds still to compare: the layout changes on every load, or the
  // whole page is one animation.
  if (movingPixels === null || movingPixels > 0.99 * totalPixels) return 'unknown';
  if (changedPixels === null) return 'different';
  return changedPixels > 2 * strayPixels + STILL_PAGE_TOLERANCE_PX ? 'different' : 'same';
}

/** Whether a page holds still, give or take an edge pixel. */
function holdsStill({ movingPixels }: Movement): boolean {
  return movingPixels !== null && movingPixels <= STILL_PAGE_TOLERANCE_PX;
}

export interface ConditionResult {
  readonly name: string;
  readonly file: string;
  readonly verdict: Verdict;
  readonly visibleInStill: boolean;
}

/**
 * Renders the per-condition verdict.
 *
 * Kept pure so the wording is testable — this is the output someone acts
 * on, and the reduced-motion caveat is the line most likely to be
 * misread if it drifts.
 */
export function describeResult(result: ConditionResult, movement: Movement): string {
  if (result.name === 'baseline') return `  ${result.name.padEnd(14)} ${result.file}`;
  if (!result.visibleInStill) {
    return (
      `  ${result.name.padEnd(14)} ${result.file}\n` +
      '                 a still cannot show this — record under it instead:\n' +
      '                 humanjs demo <url> --reduced-motion --record motion.mp4'
    );
  }
  const verdict = {
    different: 'renders differently from baseline',
    // Only what was compared can be called the same.
    same: holdsStill(movement)
      ? 'identical to baseline — the page may have no branch for it'
      : 'no change in the part that holds still — the page may have no branch for it',
    unknown: 'cannot tell, for the reason above — compare the screenshots by eye',
  }[result.verdict];
  return `  ${result.name.padEnd(14)} ${result.file}\n                 ${verdict}`;
}

interface Capture {
  readonly image: Buffer;
  /** What the site answered with, when it answered over HTTP. */
  readonly status: number | undefined;
}

/**
 * Loads the page under `media` and captures it with time held still. In a
 * profile of its own each time: a page that remembers its first visit (the
 * theme it picked, a banner it already showed) would otherwise answer every
 * later condition from memory.
 */
async function capture(
  browser: Browser,
  url: string,
  media: MediaSettings | null,
  options: CliOptions,
): Promise<Capture> {
  // On the context, so a page that reads the preference once at boot sees it.
  const context = await browser.newContext({
    viewport: options.viewport,
    ...BASELINE_MEDIA,
    ...media,
  });
  try {
    if (options.timeoutMs !== undefined) context.setDefaultTimeout(options.timeoutMs);
    const page = await context.newPage();
    // Paused before the first script runs, not after load: a clock that
    // runs in real time until the capture puts every timer-driven element
    // somewhere different on each load.
    // The pause lands a second after install so it is always in the future:
    // the installed clock keeps running in real time until paused, and a
    // pause it has already passed is an error.
    await page.clock.install({ time: FROZEN_AT });
    await page.clock.pauseAt(FROZEN_AT + 1000);
    const response = await page.goto(url, { waitUntil: 'load' });
    await page.clock.runFor(SETTLE_MS);
    return {
      image: await page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' }),
      status: response?.status(),
    };
  } finally {
    await context.close();
  }
}

/** The slice of the browser's imaging API {@link countChangedPixels} uses. */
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
 * Counts the pixels two screenshots disagree on, or returns `null` when they
 * are not the same size. The pixels where `reference` and `alsoReference`, two
 * loads of the same thing, already disagree are not counted.
 *
 * Decoded by the browser already open rather than by an image library this CLI
 * would otherwise not need.
 */
export async function countChangedPixels(
  page: Pick<Page, 'evaluate'>,
  reference: Buffer,
  screenshot: Buffer,
  alsoReference: Buffer = reference,
): Promise<number | null> {
  return page.evaluate(
    async (images) => {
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
        const { width, height, data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
        // One number per pixel, instead of four per pixel to compare.
        return { width, height, pixels: new Uint32Array(data.buffer) };
      };
      const [a, b, again] = await Promise.all([
        decode(images.reference),
        decode(images.screenshot),
        decode(images.alsoReference),
      ]);
      if (a.width !== b.width || a.height !== b.height) return null;
      let changed = 0;
      for (let i = 0; i < a.pixels.length; i += 1) {
        if (a.pixels[i] !== b.pixels[i] && a.pixels[i] === again.pixels[i]) changed += 1;
      }
      return changed;
    },
    {
      reference: reference.toString('base64'),
      screenshot: screenshot.toString('base64'),
      alsoReference: alsoReference.toString('base64'),
    },
  );
}

/** The line that says the page moves on its own, or null when it does not. */
export function describeMovement(movement: Movement): string | null {
  const { movingPixels, totalPixels } = movement;
  if (movingPixels === null) {
    return 'The page comes out in a different size on every load, so nothing can be told from comparing.';
  }
  if (holdsStill(movement)) return null;
  const share = (100 * movingPixels) / totalPixels;
  const percent = share < 1 ? 'less than 1%' : `${Math.round(share)}%`;
  return (
    `Part of the page changes on every load, even with time held still (${percent} of it).\n` +
    'That part is left out of the comparison.'
  );
}

/** Width and height of a PNG, from its header. */
function pixelsIn(png: Buffer): number {
  return png.readUInt32BE(16) * png.readUInt32BE(20);
}

/** Finds out what a page does on its own, given one load of it and a way to get more. */
export async function measureMovement(
  page: Pick<Page, 'evaluate'>,
  baseline: Buffer,
  load: () => Promise<Buffer>,
): Promise<Movement & { readonly again: Buffer }> {
  const totalPixels = pixelsIn(baseline);
  const again = await load();
  const movingPixels = await countChangedPixels(page, baseline, again);
  if (movingPixels === null || movingPixels <= STILL_PAGE_TOLERANCE_PX) {
    return { movingPixels, strayPixels: 0, totalPixels, again };
  }
  const strayPixels = await countChangedPixels(page, baseline, await load(), again);
  return strayPixels === null
    ? { movingPixels: null, strayPixels: 0, totalPixels, again }
    : { movingPixels, strayPixels, totalPixels, again };
}

/** Returns false when what answered was an error page. */
export async function runCheck(url: string, options: CliOptions): Promise<boolean> {
  const outDir = options.outDir ?? DEFAULT_OUT_DIR;
  await mkdir(outDir, { recursive: true });

  const { headless } = options;
  const browser = await launchBrowser({ headless });
  const load = async (media: MediaSettings | null): Promise<Capture> => {
    if (media?.forcedColors !== 'active') return capture(browser, url, media, options);
    const highContrast = await launchBrowser({ headless, highContrast: true });
    try {
      return await capture(highContrast, url, media, options);
    } finally {
      await highContrast.close();
    }
  };

  const results: ConditionResult[] = [];
  let movement: Movement = { movingPixels: 0, strayPixels: 0, totalPixels: 0 };
  let failedWith: number | null = null;
  try {
    // A blank tab to compare screenshots in, kept apart from the page.
    const workbench = await browser.newPage();

    let baseline: { readonly image: Buffer; readonly again: Buffer } | null = null;
    for (const { name, media, visibleInStill } of CONDITIONS) {
      const { image, status } = await load(media);
      if (status !== undefined && status >= 400) failedWith ??= status;
      const file = join(outDir, `${name}.png`);
      await writeFile(file, image);

      if (baseline === null) {
        const measured = await measureMovement(
          workbench,
          image,
          async () => (await load(media)).image,
        );
        movement = measured;
        baseline = { image, again: measured.again };
        results.push({ name, file, verdict: 'same', visibleInStill });
        continue;
      }

      const changed = await countChangedPixels(workbench, baseline.image, image, baseline.again);
      results.push({ name, file, verdict: judge(changed, movement), visibleInStill });
    }
  } finally {
    await browser.close();
  }

  console.log(`\nchecked ${url} at ${options.viewport.width}×${options.viewport.height}\n`);
  if (failedWith !== null) {
    console.log(`The site answered ${failedWith}, so this is its error page.\n`);
  }
  const movementLine = describeMovement(movement);
  if (movementLine) console.log(`${movementLine}\n`);
  for (const result of results) console.log(describeResult(result, movement));
  return failedWith === null;
}
