/**
 * Side-by-side composition for `compare`.
 *
 * Two recordings of the same tour are stacked horizontally into one clip.
 * The lanes almost never run for the same length — that is the entire
 * point, since the robotic lane finishes in a fraction of the time — so
 * the shorter one is extended by holding its final frame. Freezing while
 * the other side is still working is the comparison, rendered.
 */

import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { resolveFfmpeg } from '@humanjs/playwright';
import { onEarlyExit } from './exit';

/** One side of the clip. */
export interface StackInput {
  readonly path: string;
  readonly durationMs: number;
}

/**
 * How wide a GIF may be, both lanes together, and how many frames a second it
 * has. A GIF is there to be embedded, in a README or a chat, where nobody sees
 * more than this; the two full-size lanes would be 2560 pixels wide at 30 fps,
 * and weigh accordingly.
 */
const GIF_MAX_WIDTH = 1200;
const GIF_FPS = 15;

/**
 * Builds the filter graph for a two-lane stack, ending in `[v]`.
 *
 * `tpad=stop_mode=clone` repeats the last frame, so the lane that finishes
 * early holds on its final image instead of the stack cutting to whichever
 * side ended first. Exported for its own tests: the arithmetic is easy to
 * get backwards, and getting it backwards pads the lane that was already
 * longest.
 *
 * The lanes come out of the recorder with even sides, so their stack has even
 * sides too, which is what h264 needs. They can differ in height, when each is
 * as big as a window and somebody resized one: they are aligned at the top, and
 * it is black below the shorter one.
 */
export function buildStackFilter(leftMs: number, rightMs: number): string {
  const deficitSeconds = Math.abs(leftMs - rightMs) / 1000;
  const pad = deficitSeconds.toFixed(3);
  const left =
    leftMs < rightMs ? `[0:v]tpad=stop_mode=clone:stop_duration=${pad}[l]` : '[0:v]null[l]';
  const right =
    rightMs < leftMs ? `[1:v]tpad=stop_mode=clone:stop_duration=${pad}[r]` : '[1:v]null[r]';
  return `${left};${right};[l][r]xstack=inputs=2:layout=0_0|w0_0:fill=black[v]`;
}

/** The encoder for the final file, at the quality of a `--record` on its own. */
function videoEncoding(outputPath: string): string[] {
  // yuv420p is what makes the result play in browsers and QuickTime rather
  // than only in VLC.
  const common = ['-pix_fmt', 'yuv420p', '-crf', '18'];
  if (outputPath.toLowerCase().endsWith('.webm')) {
    return ['-c:v', 'libvpx-vp9', ...common, '-b:v', '0'];
  }
  const x264 = ['-c:v', 'libx264', ...common, '-preset', 'slow', '-tune', 'animation'];
  // `faststart` lets it start playing before all of it has arrived.
  return [...x264, '-movflags', '+faststart'];
}

/**
 * The ffmpeg runs that produce `outputPath`, in order.
 *
 * One for a video, two for a GIF: its palette has to be known before the first
 * frame is written, and working it out in the same run would hold every frame
 * in memory until the last. `palettePath` is where the first run leaves it.
 */
export function buildStackRuns(
  left: StackInput,
  right: StackInput,
  outputPath: string,
  palettePath: string,
): string[][] {
  const inputs = ['-y', '-i', left.path, '-i', right.path];
  const stack = buildStackFilter(left.durationMs, right.durationMs);
  if (!outputPath.toLowerCase().endsWith('.gif')) {
    return [
      [
        ...inputs,
        '-filter_complex',
        stack,
        '-map',
        '[v]',
        ...videoEncoding(outputPath),
        outputPath,
      ],
    ];
  }

  const frames = `${stack};[v]fps=${GIF_FPS},scale='min(${GIF_MAX_WIDTH},iw)':-1:flags=lanczos`;
  return [
    [
      ...inputs,
      '-filter_complex',
      // Weighted towards what moves, plus one transparent frame at the end so
      // that the last picture is counted as well. `Recording.toGif()` does the
      // same, and explains it.
      `${frames},format=rgba,tpad=stop=1:color=black@0,palettegen=stats_mode=diff[p]`,
      '-map',
      '[p]',
      '-frames:v',
      '1',
      palettePath,
    ],
    [
      ...inputs,
      '-i',
      palettePath,
      '-filter_complex',
      `${frames}[f];[f][2:v]paletteuse=dither=bayer:bayer_scale=5[g]`,
      '-map',
      '[g]',
      '-loop',
      '0',
      outputPath,
    ],
  ];
}

/** Runs ffmpeg, rejecting with its stderr tail so failures are diagnosable. */
async function runFfmpeg(binary: string, args: readonly string[]): Promise<void> {
  await new Promise<void>((done, reject) => {
    const child = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    // Asked to stop, ffmpeg finishes its file first. Nobody wants that one.
    const settled = onEarlyExit(() => child.kill('SIGKILL'));
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      // ffmpeg is famously chatty; only the tail is ever useful.
      stderr = (stderr + chunk.toString()).slice(-8000);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      settled();
      if (code === 0) done();
      else reject(new Error(`ffmpeg exited with code ${code}:\n${stderr.trim()}`));
    });
  });
}

/**
 * Stacks two lanes into `outputPath`. Its working files go next to the lanes.
 *
 * The video is written under another name and gets its own when it is complete,
 * so an encode that fails or is interrupted leaves what was there before, and
 * never a file that looks like a video and does not play.
 */
export async function stackVideos(
  left: StackInput,
  right: StackInput,
  outputPath: string,
): Promise<void> {
  const ffmpeg = await resolveFfmpeg();
  // Absolute, because ffmpeg reads more into a name than there is: `-` starts
  // a flag, and `a:b` is a protocol. In the same folder, so that renaming it
  // is not a copy, and with the same extension, which picks the format.
  const output = resolve(outputPath);
  const unfinished = join(dirname(output), `.unfinished-${process.pid}-${basename(output)}`);
  const discard = (): void => rmSync(unfinished, { force: true });
  const settled = onEarlyExit(discard);
  try {
    for (const args of buildStackRuns(left, right, unfinished, `${left.path}.palette.png`)) {
      await runFfmpeg(ffmpeg, args);
    }
    await rename(unfinished, output);
  } finally {
    settled();
    discard();
  }
}
