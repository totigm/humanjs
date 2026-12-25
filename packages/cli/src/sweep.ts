/**
 * One command over several `--viewport` sizes.
 *
 * Every size runs the command again in the same folder, so everything a
 * command writes has to carry the size it was made at. Otherwise the second
 * one overwrites the first and only the last is left.
 */

import { join } from 'node:path';
import type { CliOptions, Viewport } from './args';
import { DEFAULT_OUT_DIR } from './commands/check';
import { suffixFilename, viewportSuffix } from './export';

/** The options for each size asked for, in order. */
export function sweep(options: CliOptions, viewports: readonly Viewport[]): CliOptions[] {
  // One size is the overwhelmingly common case and must look untouched: the
  // output keeps the exact name that was asked for.
  if (viewports.length === 1) return viewports.map((viewport) => ({ ...options, viewport }));

  return viewports.map((viewport) => {
    const size = viewportSuffix(viewport);
    return {
      ...options,
      viewport,
      outDir: join(options.outDir ?? DEFAULT_OUT_DIR, size),
      ...(options.record !== undefined ? { record: suffixFilename(options.record, size) } : {}),
    };
  });
}
