/** What the tests that run the built command share. */

import { type ChildProcess, spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ffmpegStatic from 'ffmpeg-static';

/** The built command. */
export const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js');

/** How a program ended, and what it wrote. */
export interface Run {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** A program that is running. */
export interface RunningProgram {
  readonly child: ChildProcess;
  /** What it has written so far. */
  readonly output: { readonly stdout: string; readonly stderr: string };
  readonly ended: Promise<Run>;
}

/** Starts a program in `cwd`. */
export function start(
  command: string,
  args: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string>> = {},
): RunningProgram {
  const child = spawn(command, args, {
    cwd,
    // Its temp files go where the test can see whether any were left.
    env: { ...process.env, TMPDIR: join(cwd, 'tmp'), TMP: join(cwd, 'tmp'), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output = { stdout: '', stderr: '' };
  child.stdout.on('data', (chunk: Buffer) => {
    output.stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk: Buffer) => {
    output.stderr += chunk.toString();
  });
  const ended = new Promise<Run>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, ...output }));
  });
  return { child, output, ended };
}

/** Runs a program to its end, in `cwd`. */
export function exec(
  command: string,
  args: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string>> = {},
): Promise<Run> {
  return start(command, args, cwd, env).ended;
}

/** Width, height and length of a video or GIF, from ffmpeg's own report. */
export async function probe(path: string) {
  const { stderr } = await exec(
    ffmpegStatic as string,
    ['-hide_banner', '-i', path, '-map', '0:v:0', '-f', 'null', '-'],
    dirname(path),
  );
  const size = /Stream #0:0.*?Video:.*?, (\d+)x(\d+)/.exec(stderr);
  const clock = /Duration: (\d+):(\d+):([\d.]+)/.exec(stderr);
  if (!size || !clock) throw new Error(`could not read ${path}:\n${stderr}`);
  return {
    width: Number(size[1]),
    height: Number(size[2]),
    seconds: Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]),
  };
}
