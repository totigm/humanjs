/**
 * `humanjs run <script>` — execute a HumanJS script with no project setup.
 *
 * The browser, the `Human` instance and (optionally) the recording are
 * wired here, so the script is only the flow:
 *
 *   export default async (human) => {
 *     await human.goto('https://example.com');
 *     await human.click('text=Sign in');
 *   };
 *
 * A named `run` export is accepted too. TypeScript files are loaded
 * through tsx, so a `.ts` script works without a build step — which is
 * the point of running it this way rather than wiring tsx yourself.
 */

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type CliOptions, UsageError } from '../args';
import { runSession, type SessionFlow } from '../session';

/** The shape a script is expected to export. */
export type Flow = SessionFlow;

const FLOW_SHAPE =
  'A flow is an async function, as the default export (or as `run`):\n\n' +
  '  export default async (human) => {\n' +
  "    await human.goto('https://example.com');\n" +
  '  };';

interface FlowModule {
  readonly default?: unknown;
  readonly run?: unknown;
}

/**
 * Picks the exported flow, preferring `default` and falling back to a
 * named `run`. The error path matters: "your file exported nothing
 * callable" is the single most likely mistake, so it says exactly what
 * shape was expected instead of failing with `x is not a function`.
 */
export function selectFlow(module: FlowModule, path: string): Flow {
  // A script loaded as CommonJS arrives with all of its exports under
  // `default`, so the flow may be one level further in.
  const wrapped = module.default;
  const inner = typeof wrapped === 'object' && wrapped !== null ? (wrapped as FlowModule) : module;
  const candidate = inner.default ?? inner.run ?? module.run;
  if (typeof candidate !== 'function') {
    throw new UsageError(`${path} does not export a flow. ${FLOW_SHAPE}`);
  }
  return candidate as Flow;
}

async function loadFlow(path: string): Promise<Flow> {
  const absolute = resolve(path);
  let source: string;
  try {
    source = await readFile(absolute, 'utf8');
  } catch {
    throw new UsageError(`Script not found: ${absolute}`);
  }
  // Known without running it, and running it is what has to be avoided: a file
  // with nothing to export is a program, which would open a browser of its own.
  if (!/\bexports?\b/.test(source)) {
    throw new UsageError(
      `${path} exports nothing, so it is a program rather than a flow. In a project with ` +
        `@humanjs/playwright, run it with \`npx tsx ${path}\`.\n\n${FLOW_SHAPE}`,
    );
  }

  const url = pathToFileURL(absolute).href;
  if (/\.[cm]?tsx?$/.test(absolute)) {
    // `tsImport` rather than registering tsx's loader: outside a package
    // marked `"type": "module"`, which is where a loose script usually is,
    // Node takes a `.ts` for CommonJS and the ESM loader alone cannot run it.
    const { tsImport } = await import('tsx/esm/api');
    return selectFlow((await tsImport(url, import.meta.url)) as FlowModule, path);
  }
  return selectFlow((await import(url)) as FlowModule, path);
}

export async function runScript(path: string, options: CliOptions): Promise<void> {
  const flow = await loadFlow(path);
  const recorded = await runSession(options, `humanjs run ${path}`, flow);
  if (recorded !== null) console.log(`Recorded ${recorded} actions to ${options.record}`);
}
