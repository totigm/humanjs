import {
  generateHumanJS,
  generatePlaywrightTest,
  type PlaywrightTestOptions,
  type Timeline,
  type TimelineEvent,
} from '@humanjs/playwright';
import type { Step } from './protocol';
import { replayNote } from './replay-note';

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

/** A timeline event, with what the recorder knows about it when it comes from there. */
export type ExportedEvent = TimelineEvent & Pick<Step, 'fieldValue' | 'outside'>;

function withNote(event: ExportedEvent): TimelineEvent {
  const note = replayNote(event);
  if (note === null) return event;
  const { label } = event.params;
  return {
    ...event,
    params: { ...event.params, label: label ? `${String(label)} (${note})` : note },
  };
}

/** Pick the export format from an output filename. `.spec.ts` / `.test.ts` → spec. */
export function formatFromFilename(filename: string): ExportFormat {
  return /\.(spec|test)\.[cm]?tsx?$/i.test(filename) ? 'spec' : 'script';
}

/**
 * Generate code from a captured timeline. Wraps the events in a `Timeline` with
 * the chosen personality/seed/speed and runs the shared `@humanjs/playwright`
 * codegen, which reads the value of a secret-flagged step from the environment.
 *
 * A step that will not replay is exported anyway, under a comment that says so:
 * it is part of what the person did, and theirs to finish by hand.
 */
export function generateCode(events: readonly ExportedEvent[], options: ExportOptions): string {
  const timeline: Timeline = {
    version: 1,
    name: options.title,
    personality: options.personality ?? 'careful',
    seed: options.seed ?? null,
    speed: options.speed ?? 'human',
    durationMs: 0,
    events: events.map(withNote),
  };
  return options.format === 'script'
    ? generateHumanJS(timeline)
    : generatePlaywrightTest(timeline, options.playwright);
}
