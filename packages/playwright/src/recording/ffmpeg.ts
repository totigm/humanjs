import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/**
 * Finding and running ffmpeg.
 *
 * Only the video and GIF exporters need it, and most people who install this
 * package never export either. So it is looked up when an export starts, not
 * when the package is imported, and `ffmpeg-static` — a 45–80 MB download —
 * is an optional peer rather than something every install pays for.
 */

/** How much of ffmpeg's log to keep for an error. It prints a line per frame. */
const LOG_TAIL_CHARS = 8000;

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

/** What `ffmpeg-static` offers here: a path, or why it has none. */
type BundledFfmpeg =
  | { readonly path: string }
  | { readonly missing: 'binary' | 'package' | 'platform' };

async function findBundledFfmpeg(): Promise<BundledFfmpeg> {
  let path: string | null;
  try {
    ({ default: path } = await import('ffmpeg-static'));
  } catch {
    return { missing: 'package' };
  }
  if (path === null) return { missing: 'platform' };
  // The package names the file its install script *would* have downloaded.
  // pnpm does not run that script unless told to, so the name proves nothing.
  return isFile(path) ? { path } : { missing: 'binary' };
}

function findOnPath(): string | null {
  const name = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (directory !== '' && isFile(join(directory, name))) return join(directory, name);
  }
  return null;
}

/** The one of the three fixes that matches what was found, then the others. */
function notFoundMessage(missing: 'binary' | 'package' | 'platform'): string {
  const others =
    'install ffmpeg with your system package manager so that it is on the PATH, or set ' +
    'FFMPEG_PATH to an ffmpeg you already have.';
  switch (missing) {
    case 'binary':
      return (
        'Exporting a video or GIF needs ffmpeg. ffmpeg-static is installed, but the binary it ' +
        'downloads is missing: its install script did not run. pnpm blocks install scripts ' +
        'until you allow them, so run `pnpm approve-builds` and pick ffmpeg-static (with npm, ' +
        `\`npm rebuild ffmpeg-static\`). Otherwise, ${others}`
      );
    case 'package':
      return (
        'Exporting a video or GIF needs ffmpeg, and none was found. Install ffmpeg-static in ' +
        'your project (`npm install ffmpeg-static`; with pnpm, also run `pnpm approve-builds` ' +
        `so it can download its binary). Otherwise, ${others}`
      );
    case 'platform':
      return (
        'Exporting a video or GIF needs ffmpeg, and ffmpeg-static has no binary for ' +
        `${process.platform}-${process.arch} (so \`pnpm approve-builds\` will not help). ` +
        `Instead, ${others}`
      );
  }
}

/**
 * The ffmpeg that video and GIF exports run: `FFMPEG_PATH` if it is set, else
 * the one `ffmpeg-static` downloaded, else the one on the `PATH`.
 *
 * Throws when there is none, saying how to get one. Exporting does this by
 * itself; call it up front to find out before a long recording rather than
 * after.
 */
export async function resolveFfmpeg(): Promise<string> {
  const configured = process.env.FFMPEG_PATH;
  if (configured) {
    if (isFile(configured)) return configured;
    // Someone chose this binary. Quietly encoding with another one would hide
    // the typo.
    throw new Error(`FFMPEG_PATH is set to "${configured}", and there is no file there.`);
  }
  const bundled = await findBundledFfmpeg();
  if ('path' in bundled) return bundled.path;
  const onPath = findOnPath();
  if (onPath !== null) return onPath;
  throw new Error(notFoundMessage(bundled.missing));
}

/** Runs ffmpeg to completion, rejecting with the end of its log if it fails. */
export async function runFfmpeg(args: readonly string[]): Promise<void> {
  const binary = await resolveFfmpeg();
  await new Promise<void>((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let log = '';
    child.stderr.on('data', (chunk: Buffer) => {
      log = (log + chunk.toString()).slice(-LOG_TAIL_CHARS);
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with ${signal ?? `code ${code}`}\n${log.trim()}`));
    });
  });
}
