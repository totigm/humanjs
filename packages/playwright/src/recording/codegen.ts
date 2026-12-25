import { type EmitContext, emitEvent, type GeneratedName, relativeUrl } from './actions';
import type { Timeline, TimelineEvent } from './index';
import { asText, commentText, literal, quote } from './literals';
import { asExtension, timelinePersonality, timelineSpeed } from './settings';

/**
 * Helper emitted into generated code that uses secrets. An unset variable
 * fails on the line that needs it, by name — rather than typing an empty
 * string and failing three steps later on "wrong password".
 */
const FROM_ENV_HELPER = `function fromEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(\`Set the \${name} environment variable to run this flow.\`);
  return value;
}
`;

/**
 * `createHuman` options block, reconstructed from the timeline metadata.
 * With `ciSpeed`, emits the documented test pattern — instant in CI, the
 * recorded speed locally — so generated tests stay fast in pipelines.
 */
function createHumanOptions(timeline: Timeline, ciSpeed = false): string {
  const personality = timelinePersonality(timeline);
  const speed = quote(timelineSpeed(timeline));
  const parts =
    typeof personality === 'string'
      ? [`    personality: ${quote(personality)},`]
      : [`    personality: ${literal(asExtension(personality))},`];
  if (typeof personality === 'string' && personality !== timeline.personality) {
    parts.unshift(
      `    // Recorded as ${commentText(JSON.stringify(timeline.personality))}, whose settings are not in the timeline.`,
    );
  }
  if (timeline.seed !== null) parts.push(`    seed: ${literal(timeline.seed)},`);
  parts.push(
    ciSpeed ? `    speed: process.env.CI ? 'instant' : ${speed},` : `    speed: ${speed},`,
  );
  return `{\n${parts.join('\n')}\n  }`;
}

/** One timeline event as generated code, under its label when it has one. */
function emitAction(e: TimelineEvent, context: EmitContext): string {
  const label = commentText(e.params.label);
  const code = emitEvent(e, context);
  return indentLines(label ? `// ${label}\n${code}` : code, '  ');
}

/** The `import` for what a file uses from the package root, or nothing when it uses nothing. */
function rootImport(names: readonly string[], used: ReadonlySet<GeneratedName>): string {
  const all = [
    ...names,
    ...(used.has('KeyOrChord') ? ['type KeyOrChord'] : []),
    ...(used.has('sleep') ? ['sleep'] : []),
  ];
  return all.length > 0 ? `import { ${all.join(', ')} } from '@humanjs/playwright';\n` : '';
}

/** Options for {@link generateHumanJS} / `Recording.toHumanJS`. */
export interface HumanJSScriptOptions {
  /**
   * Export the session as a flow for `npx @humanjs/cli run`, which brings the
   * browser and the `human`, instead of as a script that opens its own.
   * Nothing has to be installed next to a flow. Default false.
   */
  readonly flow?: boolean;
}

/** The flags that make `humanjs run` replay a flow as it was recorded. */
function runFlags(timeline: Timeline): string {
  const { seed, viewport } = timeline;
  const personality = timelinePersonality(timeline);
  const speed = timelineSpeed(timeline);
  // What is left out is what the command does by itself, and a personality that
  // is not a preset, which it has no flag for.
  const flags = [
    ...(typeof personality !== 'string' || personality === 'careful'
      ? []
      : [`--personality ${personality}`]),
    ...(speed === 'human' ? [] : [`--speed ${speed}`]),
    ...(viewport && !(viewport.width === 1280 && viewport.height === 800)
      ? [`--viewport ${viewport.width}x${viewport.height}`]
      : []),
    ...(seed === null ? [] : [`--seed ${JSON.stringify(String(seed))}`]),
  ];
  if (flags.length === 0) return '';
  // It goes in a comment, which a line break would end.
  return `, recorded with ${flags.join(' ').replace(/[\r\n\u2028\u2029]+/g, ' ')}`;
}

function generateFlow(timeline: Timeline, events: readonly TimelineEvent[]): string {
  const used = new Set<GeneratedName>();
  const body = events
    .map((e) =>
      // From the `human` it is given, so that the only imports are types and the
      // file runs in a folder where the package is not installed.
      e.type === 'sleep'
        ? `  await human.sleep(${Number(e.params.ms) || 0});`
        : emitAction(e, { use: (name) => used.add(name) }),
    )
    .join('\n');
  const types = ['Human', ...(used.has('KeyOrChord') ? ['KeyOrChord'] : [])];
  return `// A flow for \`npx @humanjs/cli run\`${runFlags(timeline)}.
import type { ${types.join(', ')} } from '@humanjs/playwright';
${used.has('fromEnv') ? `\n${FROM_ENV_HELPER}` : ''}
export default async (human: Human) => {
${body}
};
`;
}

/**
 * Generates a standalone, runnable HumanJS script that replays the recorded
 * session, or a flow for the `humanjs` command with `{ flow: true }`. String
 * selectors round-trip verbatim; raw coordinates and un-captured inputs are
 * emitted with a flag so they're easy to fix up.
 */
export function generateHumanJS(timeline: Timeline, options: HumanJSScriptOptions = {}): string {
  // Assertions are a test concept; the standalone replay script drops them.
  const events = timeline.events.filter((e) => e.type !== 'assert');
  if (options.flow) return generateFlow(timeline, events);

  const used = new Set<GeneratedName>();
  const body = events.map((e) => emitAction(e, { use: (name) => used.add(name) })).join('\n');
  const { viewport } = timeline;
  return `${rootImport(['chromium', 'createHuman'], used)}
${used.has('fromEnv') ? `${FROM_ENV_HELPER}\n` : ''}async function main() {
  const browser = await chromium.launch({ headless: false });
  const page = await browser.newPage(${viewport ? `{ viewport: ${literal(viewport)} }` : ''});
  const human = await createHuman(page, ${createHumanOptions(timeline)});

${body}

  await browser.close();
}

main();
`;
}

/** Options for {@link generatePlaywrightTest} / `Recording.toPlaywright`. */
export interface PlaywrightTestOptions {
  /**
   * Keep recorded `sleep()` pauses. Default `false` — a test shouldn't carry
   * human-timing waits (slow + flaky in CI; Playwright auto-waits instead).
   */
  readonly keepSleeps?: boolean;
  /** Test title. Defaults to the recording's name, else `'recorded session'`. */
  readonly title?: string;
  /**
   * Wrap actions in `test.step(...)` groups — a new step per navigation — so
   * they show as collapsible sections in the HTML report / trace. Default false.
   */
  readonly steps?: boolean;
  /**
   * When all `goto`s share one origin, emit them as relative paths and add a
   * note to set `use.baseURL` in the Playwright config (portable across
   * environments). Default false — absolute URLs that run without any config.
   */
  readonly baseUrl?: boolean;
}

const NAV_TYPES = new Set(['goto', 'reload', 'goBack', 'goForward']);

/** The common origin of all `goto`s, or undefined if absent / mixed / relative. */
function sharedGotoOrigin(events: readonly TimelineEvent[]): string | undefined {
  let origin: string | undefined;
  for (const e of events) {
    if (e.type !== 'goto') continue;
    try {
      const o = new URL(asText(e.params.url)).origin;
      // What `file:` and `data:` addresses have instead of an origin.
      if (o === 'null') return undefined;
      if (origin === undefined) origin = o;
      else if (origin !== o) return undefined;
    } catch {
      return undefined;
    }
  }
  return origin;
}

/** Prefix every non-empty line of `block` with `pad`. */
function indentLines(block: string, pad: string): string {
  return block
    .split('\n')
    .map((line) => (line.length > 0 ? pad + line : line))
    .join('\n');
}

/** A human-ish label for a `test.step` that begins with `event`. */
function stepLabel(event: TimelineEvent, index: number, baseOrigin?: string): string {
  switch (event.type) {
    case 'goto':
      return `go to ${relativeUrl(asText(event.params.url), baseOrigin)}`;
    case 'reload':
      return 'reload';
    case 'goBack':
      return 'go back';
    case 'goForward':
      return 'go forward';
    default:
      return commentText(event.params.label) || `step ${index + 1}`;
  }
}

/** Group events into `test.step` blocks — a new step begins at each navigation. */
function emitSteps(events: readonly TimelineEvent[], context: EmitContext): string {
  const groups: TimelineEvent[][] = [];
  for (const e of events) {
    const last = groups[groups.length - 1];
    if (last === undefined || NAV_TYPES.has(e.type)) groups.push([e]);
    else last.push(e);
  }
  return groups
    .map((group, i) => {
      const [first] = group;
      const label = first ? stepLabel(first, i, context.baseOrigin) : `step ${i + 1}`;
      const inner = group.map((e) => indentLines(emitAction(e, context), '  ')).join('\n');
      return `  await test.step(${quote(label)}, async () => {\n${inner}\n  });`;
    })
    .join('\n\n');
}

/**
 * Generates a `@playwright/test` spec that replays the session through
 * HumanJS — a humanized test, not raw Playwright, since the humanization is
 * the point. Uses the `@humanjs/playwright/test` fixture for the `human`
 * (recorded personality / seed / speed applied via `test.use({ humanOptions })`),
 * runs instant in CI / recorded speed locally, drops timing `sleep()`s by
 * default, and derives the assertions it safely can.
 */
export function generatePlaywrightTest(
  timeline: Timeline,
  options: PlaywrightTestOptions = {},
): string {
  // A test shouldn't replay human-timing pauses — drop them unless asked.
  const events = options.keepSleeps
    ? timeline.events
    : timeline.events.filter((e) => e.type !== 'sleep');
  const baseOrigin = options.baseUrl ? sharedGotoOrigin(events) : undefined;
  const used = new Set<GeneratedName>();
  const context: EmitContext = { asserts: true, baseOrigin, use: (name) => used.add(name) };
  const body = options.steps
    ? emitSteps(events, context)
    : events.map((e) => emitAction(e, context)).join('\n');
  const hasAsserts = used.has('expect');
  // `test` + `expect` come from the `@humanjs/playwright/test` fixture (which
  // supplies the `human`); anything else comes from the package root.
  const fixtureImport = hasAsserts
    ? "import { expect, test } from '@humanjs/playwright/test';"
    : "import { test } from '@humanjs/playwright/test';";
  const title = options.title ?? timeline.name ?? 'recorded session';
  // `page` is only referenced by the derived assertions — omit it from the
  // test args when there are none, so the generated test has no unused fixture.
  const args = hasAsserts ? '{ human, page }' : '{ human }';
  const baseUrlNote = baseOrigin
    ? `  // Set use.baseURL = ${quote(baseOrigin)} in playwright.config.ts for these relative paths.\n\n`
    : '';
  // Outcome assertions (URL, text appeared, …) can't be derived from recorded
  // actions, so leave a guided placeholder instead of guessing them.
  const todo = [
    hasAsserts
      ? '  // TODO: add assertions for the outcome of this flow, e.g.:'
      : "  // TODO: assert the outcome — add `page` to the test args and import { expect } from '@humanjs/playwright/test', e.g.:",
    '  //   await expect(page).toHaveURL(/dashboard/);',
    "  //   await expect(page.getByText('Welcome back')).toBeVisible();",
  ].join('\n');
  // Recorded personality / seed / speed are applied via the fixture's
  // `humanOptions` option, so the test still replays with its exact settings
  // (instant in CI) while skipping the per-test createHuman boilerplate.
  const humanOptions = `humanOptions: ${createHumanOptions(timeline, true)}`;
  const use = timeline.viewport
    ? `{\n  viewport: ${literal(timeline.viewport)},\n  ${humanOptions},\n}`
    : `{ ${humanOptions} }`;
  return `${fixtureImport}
${rootImport([], used)}
${used.has('fromEnv') ? `${FROM_ENV_HELPER}\n` : ''}test.use(${use});

test(${quote(title)}, async (${args}) => {
${baseUrlNote}${body}

${todo}
});
`;
}
