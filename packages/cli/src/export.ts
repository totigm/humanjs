/**
 * Output files for `--record`.
 *
 * Which extension means what is the library's rule (`recording.save()`). What
 * is added here is the command line's side of it: a filename that means
 * nothing is a mistake in the command, reported before the browser launches,
 * so a typo costs milliseconds instead of a full run that ends with nothing
 * usable.
 */

import { resolve } from 'node:path';
import {
  type Recording,
  type RecordingFormat,
  recordingNeedsFrames,
  resolveRecordingFormat,
} from '@humanjs/playwright';
import { UsageError } from './args';

/** Throws unless `filename` maps to a supported format. Call before running. */
export function assertRecordFormat(filename: string): RecordingFormat {
  try {
    return resolveRecordingFormat(filename);
  } catch {
    throw new UsageError(
      `Cannot record to "${filename}" — the extension picks the format, and this one is not supported.\n` +
        '  .mp4 .webm  video\n' +
        '  .gif        animated GIF\n' +
        '  .json       timeline (replay it with `humanjs replay`)\n' +
        '  .spec.ts    Playwright test\n' +
        '  .ts         HumanJS flow (run it with `humanjs run`)',
    );
  }
}

/**
 * Writes the recording in the format its filename implies, and deletes the
 * frames it was made from: one `--record` is one file, so nothing else will
 * need them, and a sweep would otherwise keep every size's until the end.
 *
 * A `.ts` is written as a flow, which `humanjs run` runs as it is. The library
 * writes a script that opens its own browser and needs a project around it.
 */
export async function exportRecording(recording: Recording, filename: string): Promise<void> {
  // ffmpeg reads more into a name than there is: `-` is a flag, `a:b` a protocol.
  const path = resolve(filename);
  try {
    if (resolveRecordingFormat(path) === 'humanjs') await recording.toHumanJS(path, { flow: true });
    else await recording.save(path);
  } finally {
    await recording.dispose();
  }
}

/** Whether a format is made of captured frames, and so needs ffmpeg. */
export const recordNeedsFrames = recordingNeedsFrames;

/**
 * Inserts a suffix before a filename's extension:
 * `tour.gif` + `1440x900` → `tour-1440x900.gif`.
 *
 * The extensions are listed rather than left to `path.extname`, because
 * `.spec.ts` is two parts and `extname` sees only `.ts` — which would turn
 * `flow.spec.ts` into
 * `flow.spec-1440x900.ts` and quietly demote a Playwright test into a
 * standalone script.
 */
export function suffixFilename(filename: string, suffix: string): string {
  const lower = filename.toLowerCase();
  const known = ['.spec.ts', '.test.ts', '.webm', '.json', '.mp4', '.gif', '.ts'];
  for (const ext of known) {
    if (lower.endsWith(ext)) {
      return `${filename.slice(0, filename.length - ext.length)}-${suffix}${filename.slice(filename.length - ext.length)}`;
    }
  }
  return `${filename}-${suffix}`;
}

/** `1440x900` — the suffix a viewport contributes to an output filename. */
export function viewportSuffix(viewport: { width: number; height: number }): string {
  return `${viewport.width}x${viewport.height}`;
}
