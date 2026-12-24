/**
 * Where a command writes, checked before it starts.
 *
 * A recording takes as long as its flow, and a folder that cannot be written
 * to is known from the beginning. What is wrong here is what was typed, so it
 * is reported as such, before a browser opens.
 */

import { constants } from 'node:fs';
import { access, mkdir, stat } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { UsageError } from './args';

/** What went wrong, for the errors a path can give. */
function reason(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code;
  switch (code) {
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return 'there is no permission to write there';
    case 'EEXIST':
    case 'ENOTDIR':
      return 'part of the path is a file, not a folder';
    default:
      return error instanceof Error ? error.message : String(error);
  }
}

/** Creates the folder if it is not there, and makes sure it can be written to. */
export async function prepareFolder(path: string): Promise<void> {
  try {
    await mkdir(path, { recursive: true });
    await access(path, constants.W_OK);
  } catch (error) {
    throw new UsageError(`Cannot write to the folder "${path}": ${reason(error)}.`);
  }
}

/**
 * Makes sure `path` can be written, creating its folder if needed. `input` is
 * the file the command reads, which it must not replace.
 */
export async function prepareFile(path: string, input?: string): Promise<void> {
  if (/^\.(?:mp4|webm|gif|json|ts|(?:spec|test)\.ts)$/i.test(basename(path))) {
    throw new UsageError(`"${path}" is only an extension. Give the file a name, e.g. tour.gif.`);
  }
  await prepareFolder(dirname(path));

  const existing = await stat(path).catch(() => null);
  if (existing === null) return;
  if (existing.isDirectory()) throw new UsageError(`Cannot write to "${path}": it is a folder.`);
  // Compared by what they are rather than by name: there is more than one way
  // to write a path, and more than one path to a file.
  const source = input === undefined ? null : await stat(resolve(input)).catch(() => null);
  if (source !== null && source.dev === existing.dev && source.ino === existing.ino) {
    throw new UsageError(
      `--record "${path}" would replace the file this command reads. Record to another name.`,
    );
  }
  try {
    await access(path, constants.W_OK);
  } catch (error) {
    throw new UsageError(`Cannot write to "${path}": ${reason(error)}.`);
  }
}
