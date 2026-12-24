/**
 * `humanjs replay <timeline.json>` — re-run a recorded session and report
 * whether it still works.
 *
 * This is the half of the loop that was already built and unreachable:
 * `replayTimeline` has returned per-step pass/fail since the recorder
 * shipped, but nothing outside the library could call it. Exposing it
 * turns a recorded JSON into a regression check with no test framework
 * and no code — `--record out.json` to capture, `replay` to verify.
 *
 * The exit code is the point. Anything a CI job runs has to fail loudly,
 * so a failed step exits 1 and names the step that broke.
 */

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  chromium,
  installMouseHelper,
  type ReplayStepResult,
  type ReplayStepUpdate,
  recordReplay,
  replayTimeline,
  type Timeline,
} from '@humanjs/playwright';
import {
  type CliOptions,
  // What the entry point prints without a stack trace, with exit code 2.
  UsageError,
} from '../args';
import { assertRecordFormat, exportRecording } from '../export';
import { applyMedia } from '../media';
import { confineUploads, parseTimelineText, printable } from '../timeline';

const MARKS: Readonly<Record<ReplayStepResult['status'], string>> = {
  pass: '✓',
  fail: '✗',
  // Neither a check mark nor a cross: nobody knows whether this one works.
  skipped: '–',
};

/** `1.2s`, or `840ms` under a second — a bare ms count reads as noise. */
export function formatDuration(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** Whether the replay proved anything: something ran, and nothing that ran failed. */
export function succeeded(steps: readonly ReplayStepResult[]): boolean {
  return (
    steps.some((step) => step.status === 'pass') && !steps.some((step) => step.status === 'fail')
  );
}

/** One settled step as its lines of output. */
export function formatStep(step: ReplayStepResult, total: number): string {
  const number = String(step.index + 1).padStart(String(total).length, ' ');
  const line = `  ${MARKS[step.status]}  ${number}  ${printable(step.type)}`;
  if (step.status === 'skipped') return `${line}  skipped: ${printable(step.reason ?? '')}`;
  // Playwright explains itself over many lines; the first one says what happened.
  if (step.error) return `${line}\n        ${printable(step.error.split('\n')[0] ?? '')}`;
  return line;
}

/**
 * Renders the closing summary. Kept separate from the run so the wording
 * is unit-testable — this line is what a person reads in a CI log, and it
 * has to say which step died, and whether any were passed over, without
 * them opening anything else.
 */
export function formatSummary(
  steps: readonly ReplayStepResult[],
  total: number,
  ms: number,
): string {
  const failed = steps.find((step) => step.status === 'fail');
  const passed = steps.filter((step) => step.status === 'pass').length;
  const skipped = steps.filter((step) => step.status === 'skipped').length;
  const skips = skipped > 0 ? `, ${skipped} skipped` : '';
  const time = formatDuration(ms);

  if (failed) {
    return `FAIL  step ${failed.index + 1} of ${total} (${printable(failed.type)})${skips} · ${time}`;
  }
  if (passed === 0) return `FAIL  nothing was replayed${skips} · ${time}`;
  const count = skipped > 0 ? `${passed} of ${total}` : String(total);
  return `PASS  ${count} step${total === 1 ? '' : 's'}${skips} · ${time}`;
}

async function loadTimeline(path: string, uploadDir: string | undefined): Promise<Timeline> {
  const absolute = resolve(path);
  let text: string;
  try {
    text = await readFile(absolute, 'utf8');
  } catch {
    throw new UsageError(`Timeline not found: ${absolute}`);
  }
  return confineUploads(parseTimelineText(text, path), uploadDir, path);
}

/** Returns true when the flow was replayed and no step failed. */
export async function runReplay(path: string, options: CliOptions): Promise<boolean> {
  // Checked before anything else so a bad --record extension fails instantly.
  if (options.record) assertRecordFormat(options.record);
  const timeline = await loadTimeline(path, options.uploadDir);
  const { personality, speed, seed } = options;
  const total = timeline.events.length;

  // What was not asked for comes from the timeline, here and in the replay.
  const settings = `${personality ?? printable(timeline.personality)}, ${speed ?? timeline.speed}`;
  console.log(`replaying ${path} — ${total} steps (${settings})\n`);

  const steps: ReplayStepResult[] = [];
  const onStep = ({ status, ...step }: ReplayStepUpdate): void => {
    // Only settled steps are printed. Rendering "running" would need
    // cursor control to overwrite, and ANSI escapes turn CI logs to soup.
    if (status === 'running') return;
    const settled = { ...step, status };
    steps.push(settled);
    console.log(formatStep(settled, total));
  };
  const replayOptions = { personality, speed, seed, onStep };

  const browser = await chromium.launch({ headless: options.headless });
  const startedAt = Date.now();
  try {
    const context = await browser.newContext({ viewport: options.viewport });
    if (options.timeoutMs !== undefined) context.setDefaultTimeout(options.timeoutMs);
    await installMouseHelper(context);
    const page = await context.newPage();
    await applyMedia(page, options);

    if (options.record) {
      // recordReplay returns the Recording but discards the ReplayResult,
      // so the verdict comes from the same onStep stream either way. That
      // keeps one code path for the summary instead of two.
      const clip = await recordReplay(page, timeline, replayOptions);
      await exportRecording(clip, options.record);
    } else {
      await replayTimeline(page, timeline, replayOptions);
    }
  } finally {
    await browser.close();
  }

  const elapsed = Date.now() - startedAt;
  console.log(`\n  ${formatSummary(steps, total, elapsed)}`);
  if (options.record) console.log(`  recorded to ${options.record}`);

  return succeeded(steps);
}
