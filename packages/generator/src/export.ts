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

/** Event types no action has. The codegen writes them as a comment of their own. */
const LEFT_OUT = { start: 'left-out', end: 'left-out-end' } as const;

/**
 * The events to generate code from. A step that will not replay gets a label
 * that says why, and a mark before and after it for {@link commentOut}.
 */
function withNote(event: ExportedEvent): TimelineEvent[] {
  const note = replayNote(event);
  if (note === null) return [event];
  const { label } = event.params;
  const params = { ...event.params, label: label ? `${String(label)} (${note})` : note };
  const mark = (type: string): TimelineEvent => ({ type, params: {}, tMs: 0, durationMs: 0 });
  return [mark(LEFT_OUT.start), { ...event, params }, mark(LEFT_OUT.end)];
}

/** Turn the calls between two marks into comments, and drop the marks. */
function commentOut(code: string): string {
  const mark = (type: string): string => `^ *// unsupported action: ${type}\\n`;
  const marked = new RegExp(`${mark(LEFT_OUT.start)}([^]*?)${mark(LEFT_OUT.end)}`, 'gm');
  return code.replace(marked, (_, calls: string) => calls.replace(/^( *)(?!\/\/| |$)/gm, '$1// '));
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
 * A step that will not replay is exported as a comment, under another that says
 * why: it is part of what the person did, and theirs to finish by hand.
 */
export function generateCode(events: readonly ExportedEvent[], options: ExportOptions): string {
  const timeline: Timeline = {
    version: 1,
    name: options.title,
    personality: options.personality ?? 'careful',
    seed: options.seed ?? null,
    speed: options.speed ?? 'human',
    durationMs: 0,
    events: events.flatMap(withNote),
  };
  return commentOut(
    options.format === 'script'
      ? generateHumanJS(timeline)
      : generatePlaywrightTest(timeline, options.playwright),
  );
}
