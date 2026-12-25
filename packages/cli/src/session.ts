/**
 * The browser session every command runs in.
 *
 * Each command used to open its own, twice: once for when it records and once
 * for when it does not. Every flag then had to be wired in each of those
 * places, and some were wired in only one, so `--speed` and `--timeout` did
 * nothing next to `--record`. What the flags mean is decided here, once.
 */

import {
  createHuman,
  type Human,
  installMouseHelper,
  type Recording,
  resolveFfmpeg,
} from '@humanjs/playwright';
import type { Browser, BrowserContext, Page } from 'playwright';
import { type CliOptions, DEFAULT_PERSONALITY, DEFAULT_SPEED } from './args';
import { launchBrowser, SetupError } from './browser';
import { assertRecordFormat, exportRecording, recordNeedsFrames } from './export';
import { buildMediaSettings, type MediaSettings } from './media';
import { type BorrowedBrowser, inWindow, withMyBrowser } from './my-browser';

/** What a command does once the page is there. */
export type SessionFlow = (human: Human, page: Page) => Promise<void> | void;

/**
 * Opens a context set up the way the flags ask.
 *
 * The media settings are on the context rather than on a page, so that a page
 * which reads a preference once, at boot, or opens a second one, sees it too.
 */
export async function openContext(
  browser: Browser,
  options: CliOptions,
  media: MediaSettings | null,
): Promise<BrowserContext> {
  const context = await browser.newContext({ viewport: options.viewport, ...media });
  if (options.timeoutMs !== undefined) context.setDefaultTimeout(options.timeoutMs);
  return context;
}

/**
 * Runs `use` on a page set up the way the flags ask, and closes what was opened
 * for it whatever happens: a window in the person's browser if there is one,
 * and otherwise a browser of its own. With `cursor`, the page shows one.
 */
export async function withPage<T>(
  options: CliOptions,
  mine: BorrowedBrowser | null,
  { cursor }: { readonly cursor: boolean },
  use: (page: Page) => Promise<T>,
): Promise<T> {
  if (mine) {
    return inWindow(mine, options, async (page) => {
      if (cursor) await installMouseHelper(page.context());
      return use(page);
    });
  }
  const { headless, forcedColors } = options;
  const browser = await launchBrowser({ headless, highContrast: forcedColors });
  try {
    const context = await openContext(browser, options, buildMediaSettings(options));
    if (cursor) await installMouseHelper(context);
    return await use(await context.newPage());
  } finally {
    await browser.close();
  }
}

/** A page driven by a `Human` with the personality, speed and seed asked for. */
async function withHuman<T>(
  options: CliOptions,
  mine: BorrowedBrowser | null,
  use: (human: Human, page: Page) => Promise<T>,
  { filmed = false }: { readonly filmed?: boolean } = {},
): Promise<T> {
  const speed = options.speed ?? DEFAULT_SPEED;
  // `instant` has no motion to show, so the overlay would be a script on
  // every page for nothing. A video is the exception: without a cursor its
  // clicks happen by themselves.
  const cursor = speed !== 'instant' || filmed;
  return withPage(options, mine, { cursor }, async (page) => {
    const human = await createHuman(page, {
      personality: options.personality ?? DEFAULT_PERSONALITY,
      speed,
      seed: options.seed,
      // The context has it already, which also covers pages opened later.
      cursor: false,
    });
    return use(human, page);
  });
}

/** Runs a flow and records it. The recording is the caller's to dispose of. */
export function recordSession(
  options: CliOptions,
  mine: BorrowedBrowser | null,
  recording: { readonly name: string; readonly video: boolean },
  flow: SessionFlow,
): Promise<Recording> {
  return withHuman(
    options,
    mine,
    (human, page) => human.record(recording, async () => flow(human, page)),
    { filmed: recording.video },
  );
}

/**
 * Runs a flow, recording it to `--record` if that was given. `flowMayClose` is
 * for a flow of somebody else, which may close the page and go on without it.
 *
 * Returns how many actions were recorded, or null when nothing was.
 */
export async function runSession(
  options: CliOptions,
  name: string,
  flow: SessionFlow,
  { flowMayClose = false }: { readonly flowMayClose?: boolean } = {},
): Promise<number | null> {
  if (options.record === undefined) {
    await withMyBrowser(
      options,
      (mine) => withHuman(options, mine, async (human, page) => flow(human, page)),
      { flowMayClose },
    );
    return null;
  }
  const video = recordNeedsFrames(assertRecordFormat(options.record));
  const recording = await withMyBrowser(
    options,
    (mine) => recordSession(options, mine, { name, video }, flow),
    { flowMayClose },
  );
  await exportRecording(recording, options.record);
  return recording.timeline.events.length;
}

/**
 * Makes sure a video or GIF can be written before recording one. The library
 * finds this out when it exports, which is after the run.
 *
 * What it says is for a project that can install a package. This command brings
 * ffmpeg-static itself, and under `npx` there is no project: when its binary is
 * missing, what is left is an ffmpeg of the machine's own.
 */
export async function requireFfmpeg(record: string): Promise<void> {
  try {
    await resolveFfmpeg();
  } catch (error) {
    // Set to a path with nothing there, which the library says best.
    if (process.env.FFMPEG_PATH) throw new SetupError((error as Error).message);
    throw new SetupError(
      `Writing "${record}" needs ffmpeg, and there is none here: the one this command comes with ` +
        'was not downloaded, which happens when install scripts are blocked or the machine was ' +
        'offline.\nInstall ffmpeg with your system package manager (`brew install ffmpeg`, ' +
        '`apt-get install ffmpeg`), or set FFMPEG_PATH to one you have. ' +
        'A .json, .ts or .spec.ts recording does not need it.',
    );
  }
}
