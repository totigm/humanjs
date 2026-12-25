import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildStackFilter, buildStackRuns, stackVideos } from './stack';

describe('buildStackFilter', () => {
  it('pads the shorter lane, never the longer one', () => {
    // The robotic lane finishes first, so it is the one that must hold.
    const filter = buildStackFilter(2000, 9000);
    expect(filter).toContain('[0:v]tpad=stop_mode=clone:stop_duration=7.000[l]');
    expect(filter).toContain('[1:v]null[r]');
  });

  it('pads the right lane when it is the shorter one', () => {
    const filter = buildStackFilter(9000, 2000);
    expect(filter).toContain('[1:v]tpad=stop_mode=clone:stop_duration=7.000[r]');
    expect(filter).toContain('[0:v]null[l]');
  });

  it('pads neither when the lanes match', () => {
    const filter = buildStackFilter(5000, 5000);
    expect(filter).not.toContain('tpad');
  });

  it('expresses the pad in seconds, not milliseconds', () => {
    // ffmpeg reads stop_duration as seconds; passing ms silently freezes
    // the lane for a quarter of an hour.
    expect(buildStackFilter(0, 1500)).toContain('stop_duration=1.500');
  });
});

describe('buildStackRuns', () => {
  const runs = (output: string) =>
    buildStackRuns(
      { path: 'a.mp4', durationMs: 1000 },
      { path: 'b.mp4', durationMs: 4000 },
      output,
      'palette.png',
    );

  it.each(['out.mp4', 'out.webm', 'out.gif'])('reads both lanes in order for %s', (output) => {
    for (const args of runs(output)) {
      expect(args.slice(0, 5)).toEqual(['-y', '-i', 'a.mp4', '-i', 'b.mp4']);
      // ffmpeg rejects -vf alongside -filter_complex.
      expect(args).not.toContain('-vf');
    }
    expect(runs(output).at(-1)?.at(-1)).toBe(output);
  });

  it('encodes a video in one run, so that it plays outside VLC', () => {
    expect(runs('out.mp4')).toHaveLength(1);
    expect(runs('OUT.MP4')[0]).toEqual(expect.arrayContaining(['libx264', 'yuv420p', '18']));
    // Left to itself, ffmpeg gives VP9 a bitrate made for thumbnails.
    expect(runs('out.webm')[0]).toEqual(expect.arrayContaining(['libvpx-vp9', '18', '-b:v', '0']));
  });

  it('works out the palette of a GIF first, then uses it', () => {
    const [first, second, ...rest] = runs('out.gif');
    expect(rest).toEqual([]);
    expect(first?.at(-1)).toBe('palette.png');
    expect(first?.join(' ')).toContain('palettegen');
    expect(second?.slice(5, 7)).toEqual(['-i', 'palette.png']);
    expect(second?.join(' ')).toContain('paletteuse');
    // The same frames in both, or the palette would be for another picture.
    for (const args of [first, second]) expect(args?.join(' ')).toContain('fps=15,scale=');
  });
});

// The stand-in for ffmpeg is a script, which Windows does not run by its name.
describe.skipIf(process.platform === 'win32')('stackVideos', () => {
  let dir: string;
  const lane = (name: string) => ({ path: join(dir, name), durationMs: 1000 });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'humanjs-stack-'));
    // Starts writing the file it was asked for, and fails or not.
    await writeFile(
      join(dir, 'ffmpeg'),
      `#!/bin/sh
for output; do :; done
echo encoded > "$output"
exit $FAKE_FFMPEG_CODE
`,
      { mode: 0o755 },
    );
    vi.stubEnv('FFMPEG_PATH', join(dir, 'ffmpeg'));
    await mkdir(join(dir, 'out'));
    await writeFile(join(dir, 'out', 'clip.mp4'), 'the last one');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it('replaces what was there when the video is complete', async () => {
    vi.stubEnv('FAKE_FFMPEG_CODE', '0');
    await stackVideos(lane('left.mp4'), lane('right.mp4'), join(dir, 'out', 'clip.mp4'));
    expect(await readFile(join(dir, 'out', 'clip.mp4'), 'utf8')).toBe('encoded\n');
    expect(await readdir(join(dir, 'out'))).toEqual(['clip.mp4']);
  });

  it('leaves what was there, and nothing else, when the encode fails', async () => {
    vi.stubEnv('FAKE_FFMPEG_CODE', '1');
    const stacked = stackVideos(lane('left.mp4'), lane('right.mp4'), join(dir, 'out', 'clip.mp4'));
    await expect(stacked).rejects.toThrow('ffmpeg exited with code 1');
    expect(await readFile(join(dir, 'out', 'clip.mp4'), 'utf8')).toBe('the last one');
    expect(await readdir(join(dir, 'out'))).toEqual(['clip.mp4']);
  });
});
