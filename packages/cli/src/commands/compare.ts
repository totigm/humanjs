/**
 * `humanjs compare <url>` — the side-by-side, generated for your own site.
 *
 * `CLAUDE.md` names a robotic-vs-humanized side-by-side as the hero asset
 * every marketing surface links to. Until now only this repo could make
 * one, against a synthetic page. This makes one of *your* site, which is
 * the version anybody actually wants to share.
 *
 * The robotic lane is not a simulation of bad automation: it is
 * `speed: 'instant'`, a documented mode that bypasses humanization and
 * runs as straight Playwright. Both lanes execute the identical tour, so
 * the only variable on screen is the motion.
 */

import { rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MyBrowser } from '@humanjs/playwright';
import type { Page } from 'playwright';
import { type CliOptions, DEFAULT_PERSONALITY, UsageError } from '../args';
import { errorPageLine } from '../error-page';
import { onEarlyExit } from '../exit';
import { assertRecordFormat, recordNeedsFrames } from '../export';
import { withMyBrowser } from '../my-browser';
import { recordSession } from '../session';
import { stackVideos } from '../stack';
import { type TourResult, tour } from './demo';

/** Where the composed file lands when `--record` is not given. */
export const DEFAULT_OUTPUT = 'humanjs-compare.mp4';

/**
 * Paints a lane label over the page.
 *
 * Done in CSS through `body::before` rather than burned in with ffmpeg's
 * `drawtext`: that filter needs a font file on the host, which is exactly
 * the kind of thing that works on one machine and not the next. The
 * browser already has fonts.
 */
export function laneLabelCss(text: string, accent: string): string {
  return `
    body::before {
      content: ${JSON.stringify(text)};
      position: fixed;
      top: 0; left: 0; right: 0;
      z-index: 2147483647;
      padding: 10px 0;
      background: #020203;
      color: ${accent};
      font: 600 12px/1.4 ui-monospace, "SF Mono", monospace;
      letter-spacing: 0.22em;
      text-transform: uppercase;
      text-align: center;
      pointer-events: none;
    }
  `;
}

/** The slice of the page's own API {@link paintLabel} uses. */
interface StyledPage {
  CSSStyleSheet: new () => { replaceSync(css: string): void };
  document: { adoptedStyleSheets: unknown[] };
}

/**
 * Adds the label to a page, whatever the page's Content Security Policy.
 *
 * A `<style>` element is what a policy forbids, and Playwright's
 * `addStyleTag` fails on such a site. A stylesheet made in script is not
 * markup, so policies do not apply to it. The alternative, telling the
 * browser to ignore the policy, would also let through whatever the site
 * blocks on purpose, and compare something its visitors never see.
 */
async function paintLabel(page: Page, css: string): Promise<void> {
  await page.evaluate((text) => {
    // Runs in the page. This package compiles without the DOM library, so the
    // two browser globals it needs are named above.
    const { CSSStyleSheet, document } = globalThis as unknown as StyledPage;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }, css);
}

/**
 * How the lanes are encoded. They are read once, by the encode that stacks
 * them, and deleted: close to lossless so that nothing is lost twice, and as
 * fast as x264 goes, since the size does not matter.
 */
const LANE_ENCODING = { crf: 8, preset: 'ultrafast' } as const;

/** One recorded lane, with what its tour found on the page. */
interface Lane extends TourResult {
  readonly path: string;
  readonly durationMs: number;
}

async function recordLane(
  url: string,
  outputPath: string,
  label: string,
  accent: string,
  options: CliOptions,
  mine: MyBrowser | null,
  /** Omit on the first lane, so it chooses; pass its choice to the second. */
  hoverTarget?: string | null,
): Promise<Lane> {
  let found: TourResult = { hoverTarget: null, errorStatus: undefined };
  const recording = await recordSession(
    options,
    mine,
    { name: label, video: true },
    async (human, page) => {
      found = await tour(human, page, url, {
        afterLoad: (p) => paintLabel(p, laneLabelCss(label, accent)),
        hoverTarget,
      });
    },
  );
  try {
    await recording.toVideo(outputPath, LANE_ENCODING);
  } finally {
    await recording.dispose();
  }
  return { path: outputPath, durationMs: recording.durationMs, ...found };
}

export async function runCompare(url: string, options: CliOptions): Promise<void> {
  const output = options.record ?? DEFAULT_OUTPUT;
  if (!recordNeedsFrames(assertRecordFormat(output))) {
    throw new UsageError(
      `compare produces a video, so --record needs a .mp4, .webm or .gif filename — got "${output}".`,
    );
  }
  const personality = options.personality ?? DEFAULT_PERSONALITY;

  const dir = await mkdtemp(join(tmpdir(), 'humanjs-compare-'));
  const settled = onEarlyExit(() => rmSync(dir, { recursive: true, force: true }));
  try {
    const [left, right] = await withMyBrowser(options, async (mine) => {
      // The pace is what is being compared, so both lanes set their own and
      // `--speed` has no say.
      console.log('recording the Playwright lane (speed: instant)…');
      const left = await recordLane(
        url,
        join(dir, 'left.mp4'),
        'Playwright · no humanization',
        '#8a857c',
        { ...options, speed: 'instant' },
        mine,
      );

      if (left.errorStatus !== undefined) console.log(errorPageLine(left.errorStatus));
      console.log(`recording the HumanJS lane (${personality})…`);
      const right = await recordLane(
        url,
        join(dir, 'right.mp4'),
        `HumanJS · ${personality}`,
        '#f5a55c',
        { ...options, speed: 'human' },
        mine,
        // Same element as the first lane, not whichever one this lane's own
        // scrolling happens to leave on screen.
        left.hoverTarget,
      );
      return [left, right];
    });

    console.log('combining…');
    await stackVideos(left, right, output);

    const ratio = (right.durationMs / Math.max(left.durationMs, 1)).toFixed(1);
    console.log(
      `\n  ${output}\n  Playwright ${(left.durationMs / 1000).toFixed(1)}s · HumanJS ${(right.durationMs / 1000).toFixed(1)}s (${ratio}× longer, and that is the point)`,
    );
  } finally {
    // The lanes are intermediates; only the composed file is wanted.
    await rm(dir, { recursive: true, force: true });
    settled();
  }
}
