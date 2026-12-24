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
  type Recording,
  type ReplayStepResult,
  type ReplayStepUpdate,
  recordReplay,
  replayTimeline,
  type Timeline,
  timelineSecrets,
} from '@humanjs/playwright';
import type { Page } from 'playwright';
import {
  type CliOptions,
  // What the entry point prints without a stack trace, with exit code 2.
  UsageError,
} from '../args';
import { errorPageLine, type SiteAnswers, watchAnswers } from '../error-page';
import { isLeaving } from '../exit';
import { assertRecordFormat, exportRecording } from '../export';
import { explainClosing, WindowGoneError, withMyBrowser } from '../my-browser';
import { withPage } from '../session';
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

/** The steps that ask the site for a page. */
const NAVIGATIONS: ReadonlySet<string> = new Set(['goto', 'reload', 'goBack', 'goForward']);

/**
 * Why a step that Playwright passed is a failure after all: it asked the site
 * for a page and got its error page.
 *
 * To Playwright any answer is a success, and a flow with nothing after it that
 * needs the real page would pass. Only for steps that ask for a page: what
 * comes back from a form may be an error on purpose, such as the 422 of one
 * that was filled in wrong.
 */
export function navigationProblem(
  type: string,
  errorStatus: number | undefined,
): string | undefined {
  return errorStatus !== undefined && NAVIGATIONS.has(type)
    ? errorPageLine(errorStatus)
    : undefined;
}

/** Stops before a browser opens when the timeline reads a variable nobody allowed. */
export function checkSecrets(
  timeline: Timeline,
  allowed: readonly string[] = [],
  source: string,
): void {
  const refused = timelineSecrets(timeline).filter((name) => !allowed.includes(name));
  if (refused.length === 0) return;
  throw new UsageError(
    `${source} types what these environment variables hold: ${refused.join(', ')}.\n` +
      `If that is what you want, allow it with ${refused.map((name) => `--secret ${name}`).join(' ')}.`,
  );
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
  checkSecrets(timeline, options.secrets, path);
  const { personality, speed, seed, secrets } = options;
  const total = timeline.events.length;

  // What was not asked for comes from the timeline, here and in the replay.
  const settings = `${personality ?? printable(timeline.personality)}, ${speed ?? timeline.speed}`;
  console.log(`replaying ${path} — ${total} steps (${settings})\n`);

  const steps: ReplayStepResult[] = [];
  const stop = new AbortController();
  let answers: SiteAnswers | undefined;
  /** The step it is at, until that one is over. */
  let running: Pick<ReplayStepUpdate, 'index' | 'type'> | undefined;
  /** The step that ended it, until it is known why. */
  let failed: ReplayStepResult | undefined;
  /** Whether the person's window is gone. The replay does not notice in a pause, and goes on. */
  let isGone = () => false;
  const onStep = ({ status, ...step }: ReplayStepUpdate): void => {
    if (stop.signal.aborted || isLeaving() || isGone()) return;
    // Only settled steps are printed. Rendering "running" would need
    // cursor control to overwrite, and ANSI escapes turn CI logs to soup.
    if (status === 'running') {
      running = step;
      answers?.forget();
      return;
    }
    const problem =
      status === 'pass' ? navigationProblem(step.type, answers?.errorStatus()) : undefined;
    if (problem !== undefined) stop.abort();
    const settled: ReplayStepResult =
      problem === undefined ? { ...step, status } : { ...step, status: 'fail', error: problem };
    if (status === 'fail') {
      failed = settled;
      return;
    }
    running = undefined;
    steps.push(settled);
    console.log(formatStep(settled, total));
  };
  const replayOptions = { personality, speed, seed, secrets, onStep };

  /** Returns the recording, if there is to be one. */
  const replay = async (page: Page): Promise<Recording | null> => {
    // recordReplay returns the Recording but discards the ReplayResult,
    // so the verdict comes from the same onStep stream either way. That
    // keeps one code path for the summary instead of two. It is not stopped
    // at an error page: that would throw away the video that shows it.
    if (options.record) return recordReplay(page, timeline, replayOptions);
    await replayTimeline(page, timeline, { ...replayOptions, signal: stop.signal }).catch(
      (error: unknown) => {
        // Stopped from here, at a step that is already reported.
        if (!stop.signal.aborted) throw error;
      },
    );
    return null;
  };

  const viewport = options.viewportGiven
    ? options.viewport
    : (timeline.viewport ?? options.viewport);
  let startedAt = Date.now();
  let clip: Recording | null = null;
  try {
    clip = await withMyBrowser(options, (mine) =>
      withPage({ ...options, viewport }, mine, { cursor: true }, async (page) => {
        // Opening the browser is not part of it, and neither is waiting for permission.
        startedAt = Date.now();
        answers = watchAnswers(page);
        isGone = () => mine !== null && page.isClosed();
        const recording = await replay(page);
        const gone = mine && failed && (await explainClosing(mine, page, failed.error));
        if (gone) throw gone;
        return recording;
      }),
    );
  } catch (error) {
    if (!(error instanceof WindowGoneError) || !running) throw error;
    failed = { ...running, status: 'fail', error: error.message };
  }
  if (failed) {
    steps.push(failed);
    console.log(formatStep(failed, total));
  }
  if (clip && options.record) await exportRecording(clip, options.record);

  const elapsed = Date.now() - startedAt;
  console.log(`\n  ${formatSummary(steps, total, elapsed)}`);
  if (clip) console.log(`  recorded to ${options.record}`);

  return succeeded(steps);
}
