import {
  generateHumanJS,
  generatePlaywrightTest,
  type PlaywrightTestOptions,
  type Timeline,
  type TimelineEvent,
} from '@humanjs/playwright';

export type ExportFormat = 'spec' | 'script';

export interface ExportOptions {
  /** `spec` → a `@humanjs/playwright/test` spec; `script` → a standalone HumanJS script. */
  readonly format: ExportFormat;
  readonly personality?: string;
  readonly seed?: string | null;
  readonly speed?: string;
  /** Test title (spec only); defaults to the recording name. */
  readonly title?: string;
  /** Extra `generatePlaywrightTest` options (steps / baseUrl / keepSleeps). */
  readonly playwright?: PlaywrightTestOptions;
}

/** Pick the export format from an output filename. `.spec.ts` / `.test.ts` → spec. */
export function formatFromFilename(filename: string): ExportFormat {
  return /\.(spec|test)\.[cm]?tsx?$/i.test(filename) ? 'spec' : 'script';
}

/**
 * Generate code from a captured timeline. Wraps the events in a `Timeline` with
 * the chosen personality/seed/speed and runs the shared `@humanjs/playwright`
 * codegen, which reads the value of a secret-flagged step from the environment.
 */
export function generateCode(events: readonly TimelineEvent[], options: ExportOptions): string {
  const timeline: Timeline = {
    version: 1,
    name: options.title,
    personality: options.personality ?? 'careful',
    seed: options.seed ?? null,
    speed: options.speed ?? 'human',
    durationMs: 0,
    events,
  };
  return options.format === 'script'
    ? generateHumanJS(timeline)
    : generatePlaywrightTest(timeline, options.playwright);
}
