/**
 * Opening a browser, and what to say when this machine cannot.
 *
 * `npx @humanjs/cli demo <url>` is meant to be someone's first ten seconds
 * with the project, and three things routinely stand in the way before any
 * of our code runs:
 *
 *   - Playwright's Chromium is not on disk. npm cannot ship a browser, so a
 *     machine that has never run Playwright has none. That one is fixable
 *     from here, so it is fixed: say so in a line, download it, carry on.
 *   - There is no display to put a window on — CI, a container, an SSH
 *     session. That one is not fixable from here, and quietly switching to
 *     headless would be worse than failing: `demo` exists to be watched, and
 *     a run that reports "toured … in 17s" after showing nothing is a lie of
 *     omission. So it stops, and prints the command that does work.
 *   - Chromium is on disk but cannot start, because a bare Linux image
 *     lacks the system libraries it links against. Installing those needs
 *     root and a package manager, so that one is an instruction too.
 *
 * In every case the reader gets a sentence and a command, never Playwright's
 * stack trace. Anything this module does not recognise is rethrown untouched.
 *
 * Every command opens its browser through here — directly with
 * {@link launchBrowser}, or inside the recorder with {@link record} — so
 * the handling cannot be forgotten at one call site.
 *
 * The download mirrors `withBrowserInstall` in `@humanjs/mcp`
 * (`packages/mcp/src/session.ts`). It is repeated rather than shared on
 * purpose: the only package both depend on is `@humanjs/playwright`, and
 * "spawn an installer and write to stderr" is not something a library's
 * public API should offer its users.
 */

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { chromium } from '@humanjs/playwright';
import {
  type RecordCallback,
  type Recording,
  type RecordOptions,
  record as recordSession,
} from '@humanjs/recorder';
import type { Browser } from 'playwright';
import { parseArgs } from './args';
import { onEarlyExit } from './exit';

/**
 * Raised when the machine, rather than the command, is what needs fixing.
 *
 * The message is the whole report: it is printed as-is, without a stack
 * trace, because every one of these ends in a command to run.
 */
export class SetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SetupError';
  }
}

/** A launch failure this CLI can name. */
export type LaunchProblem = 'missing-browser' | 'no-display' | 'missing-libraries';

/**
 * Names a failed launch, or returns null for anything else.
 *
 * Deliberately narrow. Playwright has other first-run failures whose text
 * also mentions `playwright install` — missing system libraries point at
 * `install-deps`, a missing branded channel at `install chrome` — and
 * downloading Chromium fixes neither. Only the registry's own "the binary I
 * expected is not on disk" counts as a missing browser.
 */
export function classifyLaunchError(error: unknown): LaunchProblem | null {
  const message = error instanceof Error ? error.message : String(error);
  if (/Executable doesn't exist at /.test(message)) return 'missing-browser';
  // The first is Playwright's rewrite of Chromium's startup log; the second
  // is Chromium's own line, in case a future Playwright stops rewriting it.
  if (/without having a XServer running|Missing X server/.test(message)) return 'no-display';
  // Playwright checks the libraries itself on the distributions it knows;
  // everywhere else the dynamic linker is the one that reports it.
  if (
    /Host system is missing dependencies/.test(message) ||
    /error while loading shared libraries/.test(message)
  ) {
    return 'missing-libraries';
  }
  return null;
}

/** The library the dynamic linker could not find, when the error names one. */
function missingLibrary(error: unknown): string | null {
  const message = error instanceof Error ? error.message : String(error);
  return /error while loading shared libraries: ([^\s:]+)/.exec(message)?.[1] ?? null;
}

/**
 * Whether there is plainly nowhere to open a window.
 *
 * Only Linux has a display that can be absent in a way an environment
 * variable reveals; macOS and Windows always have a window server as far as
 * a process can tell. A display that is named but dead is caught afterwards,
 * by {@link classifyLaunchError}.
 */
export function lacksDisplay(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): boolean {
  return platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY;
}

/** Quotes an argument only when a shell would otherwise reinterpret it. */
function shellQuote(arg: string): string {
  if (/^[\w@%+=:,./-]+$/.test(arg)) return arg;
  return `'${arg.replaceAll("'", "'\\''")}'`;
}

/**
 * The same invocation, corrected to run without a window.
 *
 * Spelled `npx @humanjs/cli` however it was started: that form reaches this
 * package from anywhere, including a project that has it installed, whereas
 * a bare `humanjs` only exists for someone who installed it globally.
 *
 * `demo` gains `--record` when it had none. A headless tour that records
 * nothing shows nothing, so the bare `--headless` fix would trade an error
 * for a run with no visible result.
 */
export function headlessCommand(argv: readonly string[]): string {
  const { command, options } = parseArgs(argv);
  const kept = argv.filter((arg) => arg !== '--headed' && arg !== '--headless');
  const parts = ['npx', '@humanjs/cli', ...kept.map(shellQuote), '--headless'];
  if (command === 'demo' && options.record === undefined) parts.push('--record', 'tour.gif');
  return parts.join(' ');
}

/** What to print when a window was asked for and there is no display. */
export function noDisplayMessage(argv: readonly string[]): string {
  const { command, options } = parseArgs(argv);
  const recordsNothing = command === 'demo' && options.record === undefined;
  const advice = recordsNothing
    ? 'Run it headless and record the tour, so there is something to watch:'
    : 'Run it headless instead:';
  return (
    'This machine has no display, so there is nowhere to open a browser window.\n\n' +
    `${advice}\n\n` +
    `  ${headlessCommand(argv)}`
  );
}

/** `HUMANJS_AUTO_INSTALL=false` (or `0`, `no`, `off`) opts out of the download. */
export function autoInstallAllowed(env: NodeJS.ProcessEnv): boolean {
  const value = env.HUMANJS_AUTO_INSTALL?.trim().toLowerCase();
  return !(value === 'false' || value === '0' || value === 'no' || value === 'off');
}

/**
 * Everything about the host that opening a browser depends on, gathered so
 * the recovery logic can be tested without a machine in each state.
 */
export interface Host {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  /** The arguments this process was started with, minus node and the script. */
  readonly argv: readonly string[];
  /** The shell command that downloads Chromium by hand. */
  manualInstall(): string;
  /** The shell command that installs the system libraries Chromium needs. */
  manualInstallLibraries(): string;
  /** Downloads Chromium. Resolves once it is on disk, rejects otherwise. */
  download(): Promise<void>;
  /** Writes a line of progress for the person at the terminal. */
  say(line: string): void;
}

/**
 * Where the Playwright that opens the browser lives, and which version it is.
 *
 * That is the one `@humanjs/playwright` resolves, so it is looked up from
 * there. This package can have another one of its own: in a project with an
 * older Playwright, npm leaves that one to the library and puts a newer one
 * under this package. Each expects its own Chromium build, and downloading the
 * other's helps nobody.
 */
export function launchingPlaywright(from: string = import.meta.url): {
  cli: string;
  version: string;
} {
  const library = createRequire(from).resolve('@humanjs/playwright');
  const require = createRequire(library);
  const pkgPath = require.resolve('playwright/package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
    version: string;
    bin?: { playwright?: string };
  };
  return { cli: join(dirname(pkgPath), pkg.bin?.playwright ?? 'cli.js'), version: pkg.version };
}

/**
 * Runs the installer of the Playwright that will open the browser.
 *
 * Not whatever `npx playwright` would resolve to: each Playwright release
 * expects one specific Chromium build, so an installer from a different
 * version downloads a browser this CLI then cannot find.
 *
 * Its output goes to stderr. stdout is what a command reports — a replay
 * verdict someone is piping to a file, say — and a progress bar is not that.
 */
function download(cli: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'install', 'chromium'], {
      stdio: ['ignore', 2, 2],
    });
    // Ctrl-C in a terminal reaches it too, but `kill` or a cancelled CI job
    // only reaches this process, and it would go on downloading by itself.
    const settled = onEarlyExit(() => child.kill());
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      settled();
      if (code === 0) resolve();
      else reject(new Error(`playwright install exited with ${signal ?? `code ${code}`}`));
    });
  });
}

function thisHost(): Host {
  return {
    platform: process.platform,
    env: process.env,
    argv: process.argv.slice(2),
    // Pinned for the same reason the download does not use just any installer.
    manualInstall: () => `npx playwright@${launchingPlaywright().version} install chromium`,
    // It drives the system package manager, so it needs root unless it has it.
    manualInstallLibraries: () =>
      `${process.getuid?.() === 0 ? '' : 'sudo '}npx playwright@${launchingPlaywright().version} install-deps chromium`,
    download: () => download(launchingPlaywright().cli),
    say: (line) => {
      process.stderr.write(`${line}\n`);
    },
  };
}

/** Gets Chromium onto this machine, or explains exactly how to. */
async function installChromium(host: Host): Promise<void> {
  if (!autoInstallAllowed(host.env)) {
    throw new SetupError(
      'Chromium is not downloaded on this machine, and HUMANJS_AUTO_INSTALL is ' +
        'switched off, so it was not fetched for you.\n\n' +
        `Download it once with:\n\n  ${host.manualInstall()}`,
    );
  }

  host.say(
    'Chromium is not downloaded on this machine yet. Fetching it now — this happens once.\n',
  );
  try {
    await host.download();
  } catch (error) {
    // The installer has already printed its own account of what went wrong,
    // retries and all. This is the line that says what to do about it.
    const reason = error instanceof Error ? error.message : String(error);
    throw new SetupError(
      `Chromium could not be downloaded (${reason}); the output above says why.\n\n` +
        'If it was the network, run the same command again. To download it by hand:\n\n' +
        `  ${host.manualInstall()}`,
    );
  }
  host.say('');
}

/** What to print when Chromium is present but cannot be loaded. */
function missingLibrariesMessage(error: unknown, host: Host): string {
  const library = missingLibrary(error);
  return (
    'Chromium is downloaded, but it cannot start: this machine is missing system ' +
    `libraries it needs${library ? ` (the first one is ${library})` : ''}.\n\n` +
    `Install them with:\n\n  ${host.manualInstallLibraries()}`
  );
}

/**
 * The instruction for a failed launch that cannot be fixed from here, or
 * null when it is not one of those.
 */
function instructionFor(error: unknown, attempt: Attempt, host: Host): SetupError | null {
  const problem = classifyLaunchError(error);
  // A run that is already headless has no use for "run it headless".
  if (problem === 'no-display' && !attempt.headless) {
    return new SetupError(noDisplayMessage(host.argv));
  }
  if (problem === 'missing-libraries') {
    return new SetupError(missingLibrariesMessage(error, host));
  }
  return null;
}

/** What an attempt to open a browser needs to be judged by. */
interface Attempt {
  /** Whether a window was asked for. */
  readonly headless: boolean;
  /**
   * False once the caller's own code has started running against the
   * browser. From then on a failure belongs to that code: it is neither
   * relabelled nor retried, since running a flow twice repeats whatever it
   * already did to the page.
   */
  readonly stillOpening?: () => boolean;
}

/**
 * Runs something that opens a browser, turning the two known first-run
 * failures into a download or an instruction.
 *
 * Exported for its tests; commands use {@link launchBrowser} and
 * {@link record}.
 */
export async function opening<T>(
  open: () => Promise<T>,
  attempt: Attempt,
  host: Host = thisHost(),
): Promise<T> {
  const stillOpening = attempt.stillOpening ?? (() => true);

  // Known before a process is spawned, so say it before spawning one.
  if (!attempt.headless && lacksDisplay(host.platform, host.env)) {
    throw new SetupError(noDisplayMessage(host.argv));
  }

  try {
    return await open();
  } catch (error) {
    if (!stillOpening()) throw error;
    const instruction = instructionFor(error, attempt, host);
    if (instruction) throw instruction;
    if (classifyLaunchError(error) !== 'missing-browser') throw error;

    await installChromium(host);
    try {
      return await open();
    } catch (retryError) {
      if (!stillOpening()) throw retryError;
      // The usual sequel on a bare Linux image: now that Chromium exists,
      // it turns out it cannot load.
      const next = instructionFor(retryError, attempt, host);
      if (next) throw next;
      if (classifyLaunchError(retryError) !== 'missing-browser') throw retryError;
      // The installer reported success and the binary still is not where
      // Playwright looks. Rare, and not something to loop on.
      const where = retryError instanceof Error ? retryError.message.split('\n')[0] : '';
      throw new SetupError(
        `Chromium was downloaded, but Playwright still cannot find it.\n${where}\n\n` +
          `Try downloading it by hand:\n\n  ${host.manualInstall()}`,
      );
    }
  }
}

/**
 * Launches Chromium for a command that drives the browser itself.
 *
 * `highContrast` starts it the way a machine in high contrast mode does.
 * Emulating forced colors on a page is enough to look at it, and not to take a
 * full-page screenshot: Chromium paints that one with the colors the browser
 * was started with, and goes on with those afterwards.
 */
export function launchBrowser(options: {
  readonly headless: boolean;
  readonly highContrast?: boolean;
}): Promise<Browser> {
  const { headless, highContrast } = options;
  const args = highContrast ? ['--force-high-contrast'] : [];
  return opening(() => chromium.launch({ headless, args }), options);
}

/**
 * `record()` from `@humanjs/recorder`, with the same first-run handling.
 *
 * The recorder launches its own browser, so the launch cannot be wrapped
 * from outside without also wrapping the callback. The flag is what keeps
 * the two apart: once the callback has been entered the browser is plainly
 * open, and whatever goes wrong next is the flow's to report.
 */
export function record(options: RecordOptions, fn: RecordCallback): Promise<Recording> {
  let entered = false;
  return opening(
    () =>
      recordSession(options, (human, page) => {
        entered = true;
        return fn(human, page);
      }),
    { headless: options.headless ?? false, stillOpening: () => !entered },
  );
}
