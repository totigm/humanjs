/**
 * The two folders the server touches, and the rules for the names an agent
 * may use in them.
 *
 * The person who configures the server picks the folders
 * (`HUMANJS_OUTPUT_DIR`, `HUMANJS_UPLOAD_DIR`); the agent only ever picks a
 * plain file name inside one. The agent also reads web pages, and a page can
 * try to talk it into something, so these checks do not assume good faith.
 */

import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, realpath, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';

/**
 * Rejects a name that is anything but a plain, visible file name. Names
 * starting with a dot are out because of what they usually are (`.env`,
 * `.npmrc`), and because `.` and `..` are folders that look like names.
 */
function assertPlainName(filename: string, folder: string): void {
  if (basename(filename) !== filename || filename.length === 0) {
    throw new Error(
      `A filename must be a plain name with no path components, got "${filename}". The folder is always ${folder}.`,
    );
  }
  if (filename.startsWith('.')) {
    throw new Error(`A filename cannot start with a dot, got "${filename}".`);
  }
}

/** Resolves the name an agent gave a new file to its path inside `outputDir`. */
export function resolveOutputPath(outputDir: string, filename: string): string {
  assertPlainName(filename, 'HUMANJS_OUTPUT_DIR');
  return join(outputDir, filename);
}

/**
 * Fails when `path` is taken and the agent did not ask to replace it. Meant
 * to run before the work whose result goes there, so that a name collision
 * does not cost a finished recording. {@link writeOutput} enforces the same
 * rule at the moment of writing.
 */
export async function assertCanWrite(path: string, overwrite: boolean): Promise<void> {
  if (overwrite) return;
  const taken = await lstat(path).then(
    () => true,
    () => false,
  );
  if (taken) throw alreadyExists(path);
}

function alreadyExists(path: string): Error {
  return new Error(
    `"${basename(path)}" already exists in HUMANJS_OUTPUT_DIR. Choose another name, or pass overwrite: true to replace it.`,
  );
}

/**
 * Creates the file at `path` from whatever `produce` writes.
 *
 * `produce` gets a path in a staging folder, with the same name because the
 * exporters read the format off the extension. Only the finished file goes to
 * the output folder. So a failed export leaves nothing behind, an existing
 * file is never touched unless `overwrite` says so, and a symlink is replaced
 * rather than written through.
 */
export async function writeOutput(
  path: string,
  overwrite: boolean,
  produce: (stagedPath: string) => Promise<unknown>,
): Promise<string> {
  const staging = await mkdtemp(join(tmpdir(), 'humanjs-output-'));
  try {
    const staged = join(staging, basename(path));
    await produce(staged);
    await mkdir(dirname(path), { recursive: true });
    if (overwrite) await replace(path, staged);
    else {
      await copyFile(staged, path, constants.COPYFILE_EXCL).catch((error) => {
        throw errorCode(error) === 'EEXIST' ? alreadyExists(path) : error;
      });
    }
    return path;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/**
 * Puts a copy of `source` at `path`. The copy is complete, next to it, before
 * it takes the place of the old file in one step: a full disk halfway through
 * must not cost both.
 */
async function replace(path: string, source: string): Promise<void> {
  const copy = join(dirname(path), `.humanjs-${randomUUID()}.tmp`);
  try {
    await copyFile(source, copy, constants.COPYFILE_EXCL);
    await rename(copy, path);
  } finally {
    await rm(copy, { force: true });
  }
}

/**
 * Resolves the name of a file to attach to a form. Whatever this returns is
 * sent to a web page, so it has to be a regular file that really is inside
 * the folder the user set aside for uploads: symlinks are followed first and
 * the check is made on where they lead.
 *
 * There is no default folder. The server usually runs in the user's home or
 * project directory, which is where files nobody means to upload live.
 */
export async function resolveUploadPath(
  uploadDir: string | null,
  filename: string,
): Promise<string> {
  if (uploadDir === null) {
    throw new Error(
      'Uploads are off because HUMANJS_UPLOAD_DIR is not set. Ask the user to add it to the "env" block of this server in their MCP client config, pointing at a folder that holds only files meant for uploading, and to restart the client.',
    );
  }
  assertPlainName(filename, 'HUMANJS_UPLOAD_DIR');

  const folder = await realpath(uploadDir).catch(() => {
    throw new Error(`HUMANJS_UPLOAD_DIR points at "${uploadDir}", which does not exist.`);
  });
  const file = await realpath(join(folder, filename)).catch(() => {
    throw new Error(`There is no "${filename}" in HUMANJS_UPLOAD_DIR (${uploadDir}).`);
  });

  const inside = relative(folder, file);
  // `..` starts with a dot too, so one test covers both "outside the folder"
  // and "a hidden file reached through a link". `isAbsolute` is Windows,
  // where the relative path between two drives is an absolute one.
  if (isAbsolute(inside) || inside.split(sep).some((part) => part.startsWith('.'))) {
    throw new Error(
      `"${filename}" is a link that leads outside HUMANJS_UPLOAD_DIR or to a hidden file, so it cannot be uploaded.`,
    );
  }
  if (!(await stat(file)).isFile()) {
    throw new Error(`"${filename}" is not a regular file, so it cannot be uploaded.`);
  }
  return file;
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error ? String(error.code) : undefined;
}

/** Image type a screenshot's filename asks for. Throws on anything else. */
export function resolveImageType(filename: string): 'png' | 'jpeg' {
  const extension = extname(filename).toLowerCase();
  if (extension === '.png') return 'png';
  if (extension === '.jpg' || extension === '.jpeg') return 'jpeg';
  throw new Error(`A screenshot's filename must end in .png, .jpg or .jpeg, got "${filename}".`);
}

/** Export format a recording filename maps to. */
export type RecordingFormat = 'video' | 'gif' | 'timeline' | 'humanjs' | 'playwright';

/**
 * Picks a recording's export format from its filename extension.
 * `.spec.ts` / `.test.ts` → a Playwright test; a plain `.ts` → a HumanJS
 * script. Returns `null` for unsupported extensions. Checked before the
 * recording is stopped so a bad name fails without losing the take.
 */
export function resolveRecordingFormat(filename: string): RecordingFormat | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.mp4') || lower.endsWith('.webm')) return 'video';
  if (lower.endsWith('.gif')) return 'gif';
  if (lower.endsWith('.json')) return 'timeline';
  if (lower.endsWith('.spec.ts') || lower.endsWith('.test.ts')) return 'playwright';
  if (lower.endsWith('.ts')) return 'humanjs';
  return null;
}
