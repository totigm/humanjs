/**
 * Getting a finished recording onto the disk without losing it.
 *
 * A take cannot be redone for free: the agent has moved on and the page has
 * changed. So one export failing (a full disk, an ffmpeg error) must not
 * take the others with it, and there is always a timeline file to fall back
 * on, written before the slow part starts.
 */

import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { Recording } from '@humanjs/playwright';
import { type RecordingFormat, writeOutput } from './output';

/** One file to write from a recording. */
export interface ExportTarget {
  readonly path: string;
  readonly format: RecordingFormat;
}

export interface ExportReport {
  /** Paths written. */
  readonly saved: readonly string[];
  /** Files that could not be written, and why. */
  readonly failed: readonly { readonly name: string; readonly reason: string }[];
  /**
   * The timeline kept because nothing else could be saved. Null when
   * something was, or when not even this could be written.
   */
  readonly fallback: string | null;
}

/** Formats that need captured frames, not just the action timeline. */
export function needsVideo(format: RecordingFormat): boolean {
  return format === 'video' || format === 'gif';
}

export interface ExportOptions {
  readonly outputDir: string;
  /** File name, without extension, for the timeline kept as a safety copy. */
  readonly label: string;
  /** Replace files that exist. */
  readonly overwrite?: boolean;
  /** Keep the safety copy even when the targets were written. */
  readonly keepTimeline?: boolean;
}

/**
 * Writes `recording` to every target, each on its own, and releases its
 * frames.
 */
export async function exportRecording(
  recording: Recording,
  targets: readonly ExportTarget[],
  { outputDir, label, overwrite = false, keepTimeline = false }: ExportOptions,
): Promise<ExportReport> {
  // Before anything else: encoding can take minutes, and the client may be
  // gone (and this process with it) before it ends.
  const timeline = await saveTimeline(recording, outputDir, label);
  const saved: string[] = keepTimeline && timeline !== null ? [timeline] : [];
  const failed: { name: string; reason: string }[] = [];
  // The instant formats first, for the same reason.
  const ordered = [...targets].sort(
    (a, b) => Number(needsVideo(a.format)) - Number(needsVideo(b.format)),
  );
  for (const { path, format } of ordered) {
    try {
      saved.push(await writeOutput(path, overwrite, (staged) => write(recording, format, staged)));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      failed.push({ name: basename(path), reason });
    }
  }
  // Frames that cannot be deleted now are swept when the process exits.
  await recording.dispose().catch(() => undefined);
  if (saved.length === 0) return { saved, failed, fallback: timeline };
  if (timeline !== null && !keepTimeline) await rm(timeline, { force: true });
  return { saved, failed, fallback: null };
}

function write(recording: Recording, format: RecordingFormat, path: string): Promise<string> {
  switch (format) {
    case 'video':
      return recording.toVideo(path);
    case 'gif':
      return recording.toGif(path);
    case 'timeline':
      return recording.toTimeline(path);
    case 'humanjs':
      return recording.toHumanJS(path);
    case 'playwright':
      return recording.toPlaywright(path);
  }
}

/** The output folder being unusable is one of the failures to survive. */
async function saveTimeline(
  recording: Recording,
  outputDir: string,
  label: string,
): Promise<string | null> {
  for (const folder of [outputDir, tmpdir()]) {
    try {
      return await writeOutput(join(folder, `${label}.json`), false, (staged) =>
        recording.toTimeline(staged),
      );
    } catch {
      // Try the next folder.
    }
  }
  return null;
}

/**
 * File name, without extension, for a recording nobody named a file for.
 * The recording's own name comes from the agent, so only what is safe in a
 * file name is kept of it.
 */
export function defaultLabel(name: string | undefined, startedAt: number): string {
  const safe = (name ?? '')
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `${safe || 'recording'}-${startedAt}`;
}

/** What a tool says about files written, or not, one per line. */
export function describeExport({ saved, failed, fallback }: ExportReport): string {
  const lines: string[] = [];
  if (saved.length > 0) lines.push('saved recording to:', ...saved);
  for (const { name, reason } of failed) lines.push(`could not write ${name}: ${reason}`);
  if (fallback !== null) {
    lines.push(
      `Nothing else could be saved, so the action timeline was kept at ${fallback}. It can be replayed with \`npx @humanjs/cli replay\`.`,
    );
  } else if (saved.length === 0) {
    lines.push('The recording could not be saved anywhere.');
  }
  return lines.join('\n');
}
