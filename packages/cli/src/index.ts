/**
 * @humanjs/cli — the `humanjs` command.
 *
 * Five commands, all aimed at the same thing: getting from "I read the
 * README" to "I watched it move" without creating a project.
 *
 *   humanjs demo <url>      drive any page the way a person would skim it
 *   humanjs compare <url>   the same tour twice, humanized vs straight
 *   humanjs check <url>     render it under each a11y and theming path
 *   humanjs replay <file>   re-run a recorded timeline as a check
 *   humanjs run <script>    run a HumanJS flow, browser already wired
 *
 * Note on invocation: the unscoped `humanjs` name on npm belongs to an
 * unrelated package from 2022, so `npx humanjs` does NOT reach this CLI.
 * Use `npx @humanjs/cli`, or install it and the `humanjs` binary is
 * yours. The help text below says so, because someone will try.
 */

import { inspect, stripVTControlCharacters } from 'node:util';
import { type CliOptions, normalizeUrl, parseArgs, UsageError } from './args';
import { SetupError } from './browser';
import { DEFAULT_OUT_DIR, runCheck } from './commands/check';
import { DEFAULT_OUTPUT, runCompare } from './commands/compare';
import { runDemo } from './commands/demo';
import { runReplay } from './commands/replay';
import { runScript, watchForLeftovers } from './commands/run';
import { exitOnSignals } from './exit';
import { assertRecordFormat, recordNeedsFrames, viewportSuffix } from './export';
import { prepareFile, prepareFolder } from './output';
import { explainPageError, PageError } from './page-error';
import { requireFfmpeg } from './session';
import { sweep } from './sweep';

// Replaced at build time by tsdown's `define`. The fallback is what you
// see when running from source, where no build step has substituted it.
declare const __CLI_VERSION__: string | undefined;
const VERSION = typeof __CLI_VERSION__ === 'string' ? __CLI_VERSION__ : '0.0.0-dev';

const HELP = `humanjs — humanized browser automation

USAGE
  npx @humanjs/cli <command> [options]

  Installed globally, the command is just \`humanjs\`. Note that plain
  \`npx humanjs\` resolves to an unrelated 2022 package, not this one.

COMMANDS
  A <url> can be typed as example.com or localhost:3000.

  demo <url>       Drive a page the way a person would skim it: land, read
                   the heading, scroll in stages, drift the cursor over a
                   link. Never clicks — it runs on your site, not ours.
  compare <url>    Record the same tour twice -- once as straight
                   Playwright (speed: instant), once humanized -- and
                   stack them side by side into one video. The robotic
                   lane freezes on its last frame while the other is
                   still moving; that gap is the whole point.
                   Writes humanjs-compare.mp4 unless you pass --record
                   with an .mp4, .webm or .gif.
  check <url>      Render the page under each accessibility and theming
                   condition a real machine can be in -- dark,
                   forced-colors, reduced-motion -- write a screenshot of
                   each, and report which ones the page responds to,
                   against a light baseline. A condition identical to
                   baseline is a page that likely has no branch for it.
                   Time is held still while capturing, so animation does
                   not count as a difference.
  replay <file>    Re-run a recorded timeline and report whether it still
                   works. Exits 1 on the first failed step, so it drops
                   straight into CI:

                     humanjs demo <url> --record flow.json
                     humanjs replay flow.json

                   The personality, speed and seed the timeline was
                   recorded with are reused unless you override them.
                   A step the recording says too little about, such as a
                   masked password, is reported as skipped.
  run <script>     Run a HumanJS flow. The browser and the Human instance
                   are wired for you; the script exports just the flow:

                     export default async (human) => {
                       await human.goto('https://example.com');
                       await human.click('text=Sign in');
                     };

                   .ts files run directly — no build step.

OPTIONS
  A command refuses a flag it does nothing with: check takes only
  --viewport, --timeout, --out and --headless, and compare no --speed.

  --my-browser[=<name>] Work in a window of the browser you have open, with
                        your logins, and close that window at the end. The
                        command acts with your accounts there. It says what
                        to do in your browser to let it in. With several
                        browsers open, name one: --my-browser=chrome. The
                        window keeps its size. Not for check, nor with
                        --headless or --viewport
  --record <file>       Also record the session. The extension picks the
                        format: .mp4 .webm .gif .json (timeline)
                        .ts (HumanJS flow, for run)
                        .spec.ts (Playwright test)
  --personality <name>  careful | fast | distracted | precise  (careful)
  --speed <pace>        human | fast | instant                 (human)
  --seed <string>       Make the run deterministic — same seed, same
                        trajectory, every time
  --viewport <WxH>      Browser size (1280x800, or for replay the size it
                        was recorded at). Accepts a comma-separated
                        list -- 1440x900,390x844 -- to run once per size,
                        with the size in the name of every output file,
                        or of the folder check writes to
  --reduced-motion      Render under prefers-reduced-motion: reduce. The
                        only way to exercise that path without changing an
                        OS setting -- pair it with --record, since a still
                        frame cannot show motion
  --color-scheme <c>    light | dark
  --forced-colors       Render under forced-colors: active
  --out <dir>           Where check writes its screenshots (humanjs-check)
  --upload-dir <dir>    The folder replay attaches files from. A timeline
                        with uploads does not run without it
  --secret <NAME>       An environment variable replay may read. A timeline
                        that asks for one does not run without it; repeat
                        the flag for several
  --timeout <ms>        Per-action timeout. Playwright's default is 30000,
                        which makes a failing CI step wait half a minute
                        to tell you something it knew immediately
  --headed, --headless  With a window, or without one. A window is the
                        default, because the point of demo is watching it
  -h, --help            Show this
  -v, --version         Show the version

EXAMPLES
  npx @humanjs/cli demo https://example.com
  npx @humanjs/cli demo https://example.com --record tour.gif
  npx @humanjs/cli run flow.ts --record login.spec.ts --headless
  npx @humanjs/cli compare https://example.com --record before-after.mp4
  npx @humanjs/cli check https://example.com
  npx @humanjs/cli demo https://example.com --reduced-motion --record rm.mp4
  npx @humanjs/cli replay flow.json --headless
  npx @humanjs/cli demo https://your-app.com --my-browser

Docs: https://humanjs.dev`;

/** What to say when a command came without what it works on. */
const MISSING_TARGET = {
  demo: 'demo needs a URL, e.g. `humanjs demo https://example.com`.',
  compare: 'compare needs a URL, e.g. `humanjs compare https://example.com`.',
  check: 'check needs a URL, e.g. `humanjs check https://example.com`.',
  replay: 'replay needs a timeline file, e.g. `humanjs replay flow.json`.',
  run: 'run needs a script path, e.g. `humanjs run flow.ts`.',
} as const;

type RunnableCommand = keyof typeof MISSING_TARGET;

/** Runs a command that starts by opening a page, and says it in a line when that fails. */
async function onPage<T>(target: string, run: (url: string) => Promise<T>): Promise<T> {
  const url = normalizeUrl(target);
  try {
    return await run(url);
  } catch (error) {
    throw explainPageError(error, url) ?? error;
  }
}

/**
 * Runs one command once, for one viewport.
 *
 * Returns false when it ran and the answer is no: a `replay` with a failed
 * step, a `check` of an error page. The exit code depends on it.
 */
async function runOnce(
  command: RunnableCommand,
  target: string,
  options: CliOptions,
): Promise<boolean> {
  switch (command) {
    case 'demo':
      await onPage(target, (url) => runDemo(url, options));
      return true;
    case 'compare':
      await onPage(target, (url) => runCompare(url, options));
      return true;
    case 'check':
      return onPage(target, (url) => runCheck(url, options));
    case 'run':
      await runScript(target, options);
      return true;
    case 'replay':
      return runReplay(target, options);
  }
}

async function main(): Promise<void> {
  exitOnSignals();
  const { command, target, options, viewports } = parseArgs(process.argv.slice(2));

  if (command === 'help') {
    console.log(HELP);
    return;
  }
  if (command === 'version') {
    console.log(VERSION);
    return;
  }
  if (!target) throw new UsageError(MISSING_TARGET[command]);

  // `compare` writes a file whether or not one was named, so it gets a name
  // here, before anything is made of it.
  const record = options.record ?? (command === 'compare' ? DEFAULT_OUTPUT : undefined);
  if (record !== undefined && recordNeedsFrames(assertRecordFormat(record))) {
    await requireFfmpeg(record);
  }

  const runs = sweep(record === undefined ? options : { ...options, record }, viewports);
  for (const scoped of runs) {
    if (scoped.record !== undefined) {
      const reads = command === 'run' || command === 'replay' ? target : undefined;
      await prepareFile(scoped.record, reads);
    }
    if (command === 'check') await prepareFolder(scoped.outDir ?? DEFAULT_OUT_DIR);
  }

  let allPassed = true;
  for (const scoped of runs) {
    if (runs.length > 1) console.log(`\n── ${viewportSuffix(scoped.viewport)} ──`);
    const passed = await runOnce(command, target, scoped);
    if (!passed) allPassed = false;
  }

  if (command === 'run') watchForLeftovers(target);

  // Once what was printed is out: a truncated final line in a CI log is worse
  // than useless. Not later, because a replay that lost its window may be in
  // the middle of a pause, and would keep the process open until it is over.
  if (!allPassed) process.stdout.write('', () => process.exit(1));
}

main().catch((error: unknown) => {
  // A usage mistake is not a crash. Printing a stack trace for a typo
  // buries the one line that tells the user what to fix.
  if (error instanceof UsageError) {
    console.error(error.message);
    console.error('\nRun `humanjs help` for usage.');
    process.exit(2);
  }
  // The machine needs fixing, not the command and not this program. The
  // message already ends in what to run; a stack trace under it hides that.
  if (error instanceof SetupError) {
    console.error(`\n${error.message}`);
    process.exit(1);
  }
  if (error instanceof PageError) {
    console.error(error.message);
    process.exit(1);
  }
  // Playwright colours its messages, and quotes the page in them.
  console.error(stripVTControlCharacters(typeof error === 'string' ? error : inspect(error)));
  process.exit(1);
});
