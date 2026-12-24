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

import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHuman, type Human, installMouseHelper } from '@humanjs/playwright';
import type { Page } from 'playwright';
import { type CliOptions, DEFAULT_PERSONALITY, DEFAULT_SPEED, UsageError } from '../args';
import { launchBrowser, record } from '../browser';
import { assertRecordFormat, exportRecording, recordNeedsFrames } from '../export';
import { applyMedia } from '../media';

/** The shape a script is expected to export. */
export type Flow = (human: Human, page: Page) => Promise<void> | void;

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
    throw new UsageError(
      `${path} does not export a flow. Export an async function as the default export (or as \`run\`):\n\n` +
        `  export default async (human) => {\n` +
        `    await human.goto('https://example.com');\n` +
        `  };`,
    );
  }
  return candidate as Flow;
}

async function loadFlow(path: string): Promise<Flow> {
  const absolute = resolve(path);
  try {
    await access(absolute);
  } catch {
    throw new UsageError(`Script not found: ${absolute}`);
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
  // The extension is checked before the script is even loaded, so a typo
  // in --record never costs a browser launch.
  const format = options.record ? assertRecordFormat(options.record) : null;
  const flow = await loadFlow(path);
  const { seed, headless, viewport, record: output } = options;
  const personality = options.personality ?? DEFAULT_PERSONALITY;
  const speed = options.speed ?? DEFAULT_SPEED;

  if (output && format) {
    const needsFrames = recordNeedsFrames(format);
    const rec = await record(
      {
        ...(needsFrames ? { output } : {}),
        name: `humanjs run ${path}`,
        personality,
        seed,
        viewport,
        headless,
      },
      async (human, page) => {
        await applyMedia(page, options);
        await flow(human, page);
      },
    );
    if (!needsFrames) await exportRecording(rec, output);
    console.log(`Recorded ${rec.timeline.events.length} actions to ${output}`);
    return;
  }

  const browser = await launchBrowser({ headless });
  try {
    const context = await browser.newContext({ viewport });
    if (options.timeoutMs !== undefined) context.setDefaultTimeout(options.timeoutMs);
    await installMouseHelper(context);
    const page = await context.newPage();
    const human = await createHuman(page, { personality, speed, seed });
    await applyMedia(page, options);
    await flow(human, page);
  } finally {
    await browser.close();
  }
}
