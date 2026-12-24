/**
 * Argument parsing for the `humanjs` command.
 *
 * Hand-rolled rather than pulled from a library: the surface is small, and
 * keeping it dependency-free means the parser is fully unit-testable — which
 * matters more here than anywhere else in the repo, because on a CLI the
 * error messages *are* the interface. Every rejection below names the offending value and lists
 * what was expected instead.
 */

import { type MyBrowserName, parseMyBrowserName } from '@humanjs/playwright';

/** Humanization presets accepted by `--personality`. */
export const PERSONALITIES = ['careful', 'fast', 'distracted', 'precise'] as const;
export type Personality = (typeof PERSONALITIES)[number];

/** Paces accepted by `--speed`. */
export const SPEEDS = ['human', 'fast', 'instant'] as const;
export type SpeedName = (typeof SPEEDS)[number];

export type CommandName = 'demo' | 'compare' | 'check' | 'run' | 'replay' | 'help' | 'version';

export interface Viewport {
  readonly width: number;
  readonly height: number;
}

export interface CliOptions {
  /**
   * Left undefined when the user did not pass the flag, so a command can
   * tell "not specified" from "explicitly set to the default". `replay`
   * relies on it: a timeline records the personality and speed it was
   * captured with, and reproducing those beats imposing a fresh default.
   */
  readonly personality?: Personality;
  readonly speed?: SpeedName;
  readonly seed?: string;
  readonly headless: boolean;
  /** Default Playwright timeout in ms. Undefined leaves Playwright's own. */
  readonly timeoutMs?: number;
  /** Render under `prefers-reduced-motion: reduce`. */
  readonly reducedMotion?: boolean;
  /** Render under `prefers-color-scheme`. */
  readonly colorScheme?: 'light' | 'dark';
  /** Render under `forced-colors: active` (Windows High Contrast). */
  readonly forcedColors?: boolean;
  /** Directory for `check` output. */
  readonly outDir?: string;
  /** Output file for a recording; the extension picks the format. */
  readonly record?: string;
  /** The only folder a replayed timeline may attach files from. */
  readonly uploadDir?: string;
  /** The environment variables a replayed timeline may read, by name. */
  readonly secrets?: readonly string[];
  readonly viewport: Viewport;
  /**
   * True when the size came from `--viewport`. Without one, `replay` opens the
   * page at the size the timeline was recorded at.
   */
  readonly viewportGiven?: boolean;
  /**
   * Work in a window of the browser the person has open: in this one, or in the
   * only one that can be meant.
   */
  readonly myBrowser?: true | MyBrowserName;
}

export interface ParsedArgs {
  readonly command: CommandName;
  /** URL for `demo`, script path for `run`. */
  readonly target?: string;
  readonly options: CliOptions;
  /**
   * Every size requested. Usually one; `--viewport 1440x900,390x844` runs
   * the command once per entry, which is how a responsive check stops
   * being two invocations a person has to remember to keep in sync.
   */
  readonly viewports: readonly Viewport[];
}

const BROWSER_FLAGS = ['--headed', '--headless', '--viewport', '--timeout'];
const FLOW_FLAGS = [
  ...[...BROWSER_FLAGS, '--my-browser'],
  ...['--record', '--personality', '--speed', '--seed'],
  ...['--reduced-motion', '--color-scheme', '--forced-colors'],
];

/**
 * The flags each command does something with. Any other is refused: a flag that
 * is accepted and ignored reads as one that was obeyed.
 */
const COMMAND_FLAGS: Readonly<Record<Exclude<CommandName, 'help' | 'version'>, readonly string[]>> =
  {
    demo: FLOW_FLAGS,
    run: FLOW_FLAGS,
    replay: [...FLOW_FLAGS, '--upload-dir', '--secret'],
    // Each lane has its own pace, which is what is being compared.
    compare: FLOW_FLAGS.filter((flag) => flag !== '--speed'),
    // It goes through the media settings itself, and nothing in it moves.
    check: [...BROWSER_FLAGS, '--out'],
  };

/** Applied when a command has no better answer of its own. */
export const DEFAULT_PERSONALITY: Personality = 'careful';
export const DEFAULT_SPEED: SpeedName = 'human';

const DEFAULTS: CliOptions = {
  // Headed by default and on purpose: the whole point of `demo` is to
  // watch it. A headless default would make the first run look like it
  // did nothing.
  headless: false,
  viewport: { width: 1280, height: 800 },
};

/** What a timer can wait, about 24 days. With more, it fires at once instead. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** Raised for anything the user can fix by retyping the command. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

/**
 * Turns what a person typed for a URL into one a browser accepts.
 *
 * `example.com` is a URL to everyone but `page.goto`, so a missing scheme is
 * filled in: https, or http for this machine, where a dev server rarely speaks
 * TLS. A scheme that was typed is left as it is.
 */
export function normalizeUrl(input: string): string {
  const typed = /^(?:[a-z][a-z0-9+.-]*:\/\/|(?:about|data|file):)/i.test(input);
  const local = /^(?:(?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?:[:/?#]|$)/i.test(
    input,
  );
  const url = typed ? input : `${local ? 'http' : 'https'}://${input}`;
  if (!URL.canParse(url)) {
    throw new UsageError(`"${input}" is not a URL. Expected something like https://example.com.`);
  }
  return url;
}

function oneOf<T extends string>(value: string, allowed: readonly T[], flag: string): T {
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw new UsageError(`Unknown ${flag} "${value}". Expected one of: ${allowed.join(', ')}.`);
}

/**
 * Parses a comma-separated list of `WIDTHxHEIGHT`, e.g.
 * `1440x900,390x844`. Duplicates are collapsed — running the same size
 * twice writes the same file twice and helps nobody.
 */
export function parseViewportList(value: string): Viewport[] {
  const seen = new Set<string>();
  const viewports: Viewport[] = [];
  for (const part of value.split(',')) {
    const viewport = parseViewport(part);
    const key = `${viewport.width}x${viewport.height}`;
    if (seen.has(key)) continue;
    seen.add(key);
    viewports.push(viewport);
  }
  return viewports;
}

/**
 * Parses `WIDTHxHEIGHT`. Accepts the ASCII `x` and the multiplication
 * sign, because `1280×800` is what a person copying from a design tool
 * will actually paste.
 */
export function parseViewport(value: string): Viewport {
  const match = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(value.trim());
  if (!match) {
    throw new UsageError(`Invalid --viewport "${value}". Expected WIDTHxHEIGHT, e.g. 1280x800.`);
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width < 1 || height < 1) {
    throw new UsageError(`Invalid --viewport "${value}". Both sides must be at least 1px.`);
  }
  return { width, height };
}

/**
 * Refuses a value on a flag that is only ever on or off. Ignoring it would do
 * the opposite of what `--headless=false` says.
 */
function noValue(flag: string, inline: string | undefined, instead = ''): void {
  if (inline === undefined) return;
  throw new UsageError(`${flag} takes no value, got "${inline}".${instead}`);
}

/** Reads the value for a flag, accepting both `--flag value` and `--flag=value`. */
function takeValue(
  flag: string,
  inline: string | undefined,
  argv: readonly string[],
  index: number,
): { value: string; nextIndex: number } {
  if (inline !== undefined) {
    if (inline === '') throw new UsageError(`${flag} needs a value, e.g. ${flag}=something.`);
    return { value: inline, nextIndex: index };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith('-')) {
    throw new UsageError(`${flag} needs a value.`);
  }
  return { value: next, nextIndex: index + 1 };
}

/** Reads the name of a browser, reporting what is wrong with it as something to retype. */
function browserName(typed: string): MyBrowserName {
  try {
    return parseMyBrowserName(typed);
  } catch (error) {
    throw new UsageError(`--my-browser: ${(error as Error).message}`);
  }
}

/**
 * Refuses the name of a browser after a space. The flag works without one, so
 * the name would be taken for the page to open, or for the command.
 */
function noNameAfterSpace(next: string | undefined): void {
  let name: MyBrowserName;
  try {
    name = parseMyBrowserName(next ?? '');
  } catch {
    return;
  }
  throw new UsageError(`Write the browser after an equals sign: --my-browser=${name}`);
}

/** Refuses what cannot be had in the browser that the person has open. */
function checkMyBrowser(command: CommandName, options: CliOptions): void {
  if (options.myBrowser === undefined) return;
  if (command === 'check') {
    throw new UsageError(
      'check opens the page in a clean profile for every condition, so it needs a browser of its own and does not go with --my-browser.',
    );
  }
  if (options.headless) {
    throw new UsageError(
      '--my-browser uses a window you can see, so it does not go with --headless.',
    );
  }
  if (options.viewportGiven) {
    throw new UsageError(
      '--my-browser uses a real window, which keeps its size, so it does not go with --viewport.',
    );
  }
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  let command: CommandName | undefined;
  let target: string | undefined;
  let options: CliOptions = DEFAULTS;
  let viewports: readonly Viewport[] = [DEFAULTS.viewport];
  const flags: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;

    if (!arg.startsWith('-')) {
      if (command === undefined) {
        command = oneOf(
          arg,
          ['demo', 'compare', 'check', 'run', 'replay', 'help', 'version'] as const,
          'command',
        );
      } else if (target === undefined) {
        target = arg;
      } else {
        throw new UsageError(`Unexpected extra argument "${arg}".`);
      }
      continue;
    }

    const [name, inline] = splitFlag(arg);
    flags.push(name);
    switch (name) {
      case '--help':
      case '-h':
        noValue(name, inline);
        command = 'help';
        break;
      case '--version':
      case '-v':
        noValue(name, inline);
        command = 'version';
        break;
      case '--headed':
        noValue(name, inline, ' Use --headless to run without a window.');
        options = { ...options, headless: false };
        break;
      case '--headless':
        noValue(name, inline, ' Leave it out, or use --headed, to see the window.');
        options = { ...options, headless: true };
        break;
      case '--my-browser':
        if (inline === undefined) noNameAfterSpace(argv[i + 1]);
        options = { ...options, myBrowser: inline === undefined || browserName(inline) };
        break;
      case '--out': {
        const { value, nextIndex } = takeValue(name, inline, argv, i);
        i = nextIndex;
        options = { ...options, outDir: value };
        break;
      }
      case '--reduced-motion':
        noValue(name, inline, ' Leave it out to render without it.');
        options = { ...options, reducedMotion: true };
        break;
      case '--forced-colors':
        noValue(name, inline, ' Leave it out to render without it.');
        options = { ...options, forcedColors: true };
        break;
      case '--color-scheme': {
        const { value, nextIndex } = takeValue(name, inline, argv, i);
        i = nextIndex;
        options = {
          ...options,
          colorScheme: oneOf(value, ['light', 'dark'] as const, '--color-scheme'),
        };
        break;
      }
      case '--personality': {
        const { value, nextIndex } = takeValue(name, inline, argv, i);
        i = nextIndex;
        options = { ...options, personality: oneOf(value, PERSONALITIES, '--personality') };
        break;
      }
      case '--speed': {
        const { value, nextIndex } = takeValue(name, inline, argv, i);
        i = nextIndex;
        options = { ...options, speed: oneOf(value, SPEEDS, '--speed') };
        break;
      }
      case '--seed': {
        const { value, nextIndex } = takeValue(name, inline, argv, i);
        i = nextIndex;
        options = { ...options, seed: value };
        break;
      }
      case '--record': {
        const { value, nextIndex } = takeValue(name, inline, argv, i);
        i = nextIndex;
        options = { ...options, record: value };
        break;
      }
      case '--upload-dir': {
        const { value, nextIndex } = takeValue(name, inline, argv, i);
        i = nextIndex;
        options = { ...options, uploadDir: value };
        break;
      }
      case '--secret': {
        const { value, nextIndex } = takeValue(name, inline, argv, i);
        i = nextIndex;
        // Not repeated in the message: what comes after the name is the secret.
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
          throw new UsageError(
            '--secret takes the name of an environment variable, such as APP_PASSWORD, and not its value.',
          );
        }
        options = { ...options, secrets: [...(options.secrets ?? []), value] };
        break;
      }
      case '--timeout': {
        const { value, nextIndex } = takeValue(name, inline, argv, i);
        i = nextIndex;
        const ms = Number(value);
        if (!(ms > 0 && ms <= MAX_TIMEOUT_MS)) {
          throw new UsageError(
            `Invalid --timeout "${value}". Expected milliseconds, e.g. 5000, up to ${MAX_TIMEOUT_MS}.`,
          );
        }
        options = { ...options, timeoutMs: ms };
        break;
      }
      case '--viewport': {
        const { value, nextIndex } = takeValue(name, inline, argv, i);
        i = nextIndex;
        viewports = parseViewportList(value);
        options = { ...options, viewport: viewports[0] as Viewport, viewportGiven: true };
        break;
      }
      default:
        throw new UsageError(`Unknown flag "${name}". Run \`humanjs help\` to see the options.`);
    }
  }

  if (command === undefined || command === 'help' || command === 'version') {
    return { command: command ?? 'help', target, options, viewports };
  }
  checkMyBrowser(command, options);
  const known = COMMAND_FLAGS[command];
  const unused = flags.find((flag) => !known.includes(flag));
  if (unused !== undefined) {
    throw new UsageError(`${command} does not use ${unused}. It takes: ${known.join(', ')}.`);
  }
  return { command, target, options, viewports };
}

function splitFlag(arg: string): [string, string | undefined] {
  const eq = arg.indexOf('=');
  if (eq === -1) return [arg, undefined];
  return [arg.slice(0, eq), arg.slice(eq + 1)];
}
