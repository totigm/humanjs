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
import { type CliOptions, parseArgs, UsageError, type Viewport } from './args';
import { SetupError } from './browser';
import { runCheck } from './commands/check';
import { runCompare } from './commands/compare';
import { runDemo } from './commands/demo';
import { runReplay } from './commands/replay';
import { runScript } from './commands/run';
import { exitOnSignals } from './exit';
import { suffixFilename, viewportSuffix } from './export';
import { explainPageError, PageError } from './page-error';

// Replaced at build time by tsup's `define`. The fallback is what you
// see when running from source, where no build step has substituted it.
declare const __CLI_VERSION__: string | undefined;
const VERSION = typeof __CLI_VERSION__ === 'string' ? __CLI_VERSION__ : '0.0.0-dev';

const HELP = `humanjs — humanized browser automation

USAGE
  npx @humanjs/cli <command> [options]

  Installed globally, the command is just \`humanjs\`. Note that plain
  \`npx humanjs\` resolves to an unrelated 2022 package, not this one.

COMMANDS
  demo <url>       Drive a page the way a person would skim it: land, read
                   the heading, scroll in stages, drift the cursor over a
                   link. Never clicks — it runs on your site, not ours.
  compare <url>    Record the same tour twice -- once as straight
                   Playwright (speed: instant), once humanized -- and
                   stack them side by side into one video. The robotic
                   lane freezes on its last frame while the other is
                   still moving; that gap is the whole point.
                   Writes humanjs-compare.mp4 unless you pass --record.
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
  run <script>     Run a HumanJS flow. The browser and the Human instance
                   are wired for you; the script exports just the flow:

                     export default async (human) => {
                       await human.goto('https://example.com');
                       await human.click('text=Sign in');
                     };

                   .ts files run directly — no build step.

OPTIONS
  --record <file>       Also record the session. The extension picks the
                        format: .mp4 .webm .gif .json (timeline)
                        .ts (HumanJS script) .spec.ts (Playwright test)
  --personality <name>  careful | fast | distracted | precise  (careful)
  --speed <pace>        human | fast | instant                 (human)
  --seed <string>       Make the run deterministic — same seed, same
                        trajectory, every time
  --viewport <WxH>      Browser size (1280x800). Accepts a comma-separated
                        list -- 1440x900,390x844 -- to run once per size,
                        with the size appended to each output filename
  --reduced-motion      Render under prefers-reduced-motion: reduce. The
                        only way to exercise that path without changing an
                        OS setting -- pair it with --record, since a still
                        frame cannot show motion
  --color-scheme <c>    light | dark
  --forced-colors       Render under forced-colors: active
  --out <dir>           Where check writes its screenshots (humanjs-check)
  --timeout <ms>        Per-action timeout. Playwright's default is 30000,
                        which makes a failing CI step wait half a minute
                        to tell you something it knew immediately
  --headless            Run without a window (default is headed, because
                        the point of demo is watching it)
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

Docs: https://humanjs.dev`;

/** Runs a command that starts by opening `url`, and says it in a line when that fails. */
async function onPage<T>(url: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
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
  command: string,
  target: string | undefined,
  options: CliOptions,
): Promise<boolean> {
  switch (command) {
    case 'demo':
      if (!target) {
        throw new UsageError('demo needs a URL, e.g. `humanjs demo https://example.com`.');
      }
      await onPage(target, () => runDemo(target, options));
      return true;
    case 'run':
      if (!target) {
        throw new UsageError('run needs a script path, e.g. `humanjs run flow.ts`.');
      }
      await runScript(target, options);
      return true;
    case 'compare':
      if (!target) {
        throw new UsageError('compare needs a URL, e.g. `humanjs compare https://example.com`.');
      }
      await onPage(target, () => runCompare(target, options));
      return true;
    case 'check':
      if (!target) {
        throw new UsageError('check needs a URL, e.g. `humanjs check https://example.com`.');
      }
      return onPage(target, () => runCheck(target, options));
    case 'replay': {
      if (!target) {
        throw new UsageError('replay needs a timeline file, e.g. `humanjs replay flow.json`.');
      }
      return runReplay(target, options);
    }
    default:
      return true;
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

  // One size is the overwhelmingly common case and must look untouched:
  // no banner, and the output keeps the exact filename that was asked for.
  const sweeping = viewports.length > 1;
  let allPassed = true;

  for (const viewport of viewports as readonly Viewport[]) {
    const suffix = viewportSuffix(viewport);
    if (sweeping) console.log(`\n── ${suffix} ──`);
    const scoped: CliOptions = {
      ...options,
      viewport,
      ...(sweeping && options.record ? { record: suffixFilename(options.record, suffix) } : {}),
    };
    const passed = await runOnce(command, target, scoped);
    if (!passed) allPassed = false;
  }

  // Setting exitCode rather than calling process.exit lets stdout flush —
  // a truncated final line in a CI log is worse than useless.
  if (!allPassed) process.exitCode = 1;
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
