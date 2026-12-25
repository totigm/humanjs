import { mkdir, realpath, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

let parts = 0;

/**
 * Writes a file that is either the finished one or not there at all.
 *
 * `write` gets another path in the same folder, and what it leaves there takes
 * the place of `outputPath` when it is done. An encoder that fails or is killed
 * halfway otherwise leaves a short file that plays, where a good one may have
 * been. The path it gets has no extension to go by, and is absolute: ffmpeg
 * would take the start of a name such as `take:1.mp4` for a protocol.
 */
export async function replaceFile(
  outputPath: string,
  write: (path: string) => Promise<void>,
): Promise<void> {
  // Through a link, to the file it stands for.
  const target = await realpath(outputPath).catch(() => resolve(outputPath));
  const folder = dirname(target);
  await mkdir(folder, { recursive: true });
  parts += 1;
  const part = join(folder, `.humanjs-${process.pid}-${parts}.part`);
  try {
    await write(part);
    await rename(part, target);
  } catch (error) {
    await rm(part, { force: true }).catch(() => undefined);
    throw error;
  }
}
