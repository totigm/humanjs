import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ffmpegStatic from 'ffmpeg-static';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stackVideos } from './stack';
import { exec, probe } from './testing';

/** With the real ffmpeg, which is the one to say what it accepts. */
describe('stackVideos', () => {
  let dir: string;

  /** A white video of a second. */
  const lane = async (name: string, size: string) => {
    const path = join(dir, name);
    const source = `color=white:size=${size}:rate=30:duration=1`;
    const args = ['-v', 'error', '-f', 'lavfi', '-i', source, '-pix_fmt', 'yuv420p', path];
    expect(await exec(ffmpegStatic as string, args, dir)).toMatchObject({ code: 0, stderr: '' });
    return { path, durationMs: 1000 };
  };

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'humanjs-stack-'));
    await mkdir(join(dir, 'tmp'));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it.each(['mp4', 'webm', 'gif'])('stacks lanes of different heights into a .%s', async (type) => {
    const left = await lane(`left-${type}.mp4`, '320x200');
    const right = await lane(`right-${type}.mp4`, '300x240');
    const output = join(dir, `out.${type}`);
    await stackVideos(left, right, output);
    expect(await probe(output)).toMatchObject({ width: 620, height: 240 });
  });
});
