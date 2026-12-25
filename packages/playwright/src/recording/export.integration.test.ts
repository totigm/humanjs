import { spawn } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ffmpegStatic from 'ffmpeg-static';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHuman, type Human } from '../index';
import { Recording } from './index';

/**
 * Whether the exported file is the recording: right size, right length, and
 * showing the right thing at the right moment. A truncated, frozen or
 * wrong-speed video has a perfectly good header and plenty of bytes, so these
 * decode the output instead of measuring it.
 */

const FFMPEG = ffmpegStatic as string;

function ffmpeg(args: readonly string[]): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, ['-hide_banner', ...args]);
    const stdout: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout: Buffer.concat(stdout), stderr });
      else reject(new Error(`ffmpeg exited with code ${code}\n${stderr}`));
    });
  });
}

const toMs = (clock: string): number => {
  const [h, m, s] = clock.split(':').map(Number) as [number, number, number];
  return Math.round((h * 3600 + m * 60 + s) * 1000);
};

interface Video {
  readonly width: number;
  readonly height: number;
  /** What the file says it lasts, which is where a player stops. */
  readonly durationMs: number;
}

async function probe(path: string): Promise<Video> {
  const { stderr } = await ffmpeg(['-i', path, '-map', '0:v:0', '-f', 'null', '-']);
  const size = /Stream #0:0.*?Video:.*?, (\d+)x(\d+)/.exec(stderr);
  const duration = /Duration: ([\d:.]+)/.exec(stderr);
  if (!size || !duration) throw new Error(`could not read ${path}:\n${stderr}`);
  return {
    width: Number(size[1]),
    height: Number(size[2]),
    durationMs: toMs(duration[1] as string),
  };
}

/** The average colour on screen `atMs` into the video. */
async function colorAt(path: string, atMs: number): Promise<'blue' | 'red'> {
  const { stdout } = await ffmpeg([
    ...['-i', path, '-ss', (atMs / 1000).toFixed(3), '-frames:v', '1'],
    ...['-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
  ]);
  const [r, , b] = stdout;
  if (r === undefined || b === undefined) throw new Error(`no frame at ${atMs}ms in ${path}`);
  return r > b ? 'red' : 'blue';
}

/** The average colour of the very last frame in the file. */
async function lastColor(path: string): Promise<'blue' | 'red'> {
  const { stdout } = await ffmpeg([
    ...['-i', path, '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
  ]);
  const [r = 0, , b = 0] = stdout.subarray(-3);
  return r > b ? 'red' : 'blue';
}

describe('exported video (integration)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let dir: string;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    dir = await mkdtemp(join(tmpdir(), 'humanjs-export-test-'));
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await rm(dir, { recursive: true, force: true });
  });

  /** A page that is all red, at a size h264 cannot represent as it is. */
  async function redPage(): Promise<{ page: Page; human: Human; paintBlue: () => Promise<void> }> {
    const context = await browser.newContext({ viewport: { width: 375, height: 667 } });
    const page = await context.newPage();
    await page.setContent('<body style="background:rgb(220,0,0)"></body>');
    return {
      page,
      human: await createHuman(page, { cursor: false }),
      paintBlue: () =>
        page.locator('body').evaluate((body) => {
          body.setAttribute('style', 'background:rgb(0,0,220)');
        }),
    };
  }

  /** Records red, then blue, and says when the change happened. */
  async function recordRedThenBlue() {
    const { page, human, paintBlue } = await redPage();
    const startedAt = Date.now();
    let changedAtMs = 0;
    const rec = await human.record({ quality: 'fast' }, async () => {
      await human.sleep(900);
      await paintBlue();
      changedAtMs = Date.now() - startedAt;
      // Nothing moves from here on: the end of the clip is a still picture,
      // which is exactly the part a wrong duration would cut off.
      await human.sleep(1500);
    });
    await page.context().close();
    return { rec, changedAtMs };
  }

  /** The file has to last as long as what was recorded, give or take a few frames. */
  function expectDuration(video: Video, recordedMs: number): void {
    expect(video.durationMs).toBeGreaterThan(recordedMs - 200);
    expect(video.durationMs).toBeLessThan(recordedMs + 400);
  }

  it('plays back at the recorded pace in every format, at an odd viewport', async () => {
    const { rec, changedAtMs } = await recordRedThenBlue();
    const files = {
      mp4: join(dir, 'pace.mp4'),
      webm: join(dir, 'pace.webm'),
      gif: join(dir, 'pace.gif'),
    };
    await rec.toVideo(files.mp4);
    await rec.toVideo(files.webm);
    await rec.toGif(files.gif);

    for (const [format, path] of Object.entries(files)) {
      const video = await probe(path);
      expectDuration(video, rec.durationMs);
      // h264 needs even sides, so mp4 gives up the last column and row. The
      // other two have no such limit and must not lose anything.
      expect([video.width, video.height], format).toEqual(
        format === 'mp4' ? [374, 666] : [375, 667],
      );
      // Halfway through each half, so neither the capture rate nor a busy
      // machine can put the change on the wrong side of the sample.
      expect(await colorAt(path, changedAtMs / 2), `${format} before`).toBe('red');
      expect(await colorAt(path, (changedAtMs + rec.durationMs) / 2), `${format} after`).toBe(
        'blue',
      );
    }
    await rec.dispose();
  });

  it.each([
    ['just before the end', 983],
    ['at the end', 1000],
    // The closing shot is taken when the recording has been told to end.
    ['after the end', 1100],
  ])('shows a last frame that came %s, at any frame rate', async (_when, tMs) => {
    const { page, paintBlue } = await redPage();
    const frames = await mkdtemp(join(dir, 'late-'));
    const red = join(frames, 'red.jpg');
    const blue = join(frames, 'blue.jpg');
    await page.screenshot({ path: red });
    await paintBlue();
    await page.screenshot({ path: blue });
    await page.context().close();
    const capture = {
      dir: frames,
      frames: [
        { path: red, tMs: 0 },
        { path: blue, tMs },
      ],
      startedAtMs: 0,
      stoppedAtMs: 1000,
      format: 'jpeg' as const,
      fps: 30,
      droppedFrames: 0,
      cleanup: async () => {},
    };
    const rec = new Recording(capture, 0, 1000, {
      personality: 'careful',
      seed: null,
      speed: 'human',
      events: [],
    });

    const files = ['mp4', 'webm', 'gif', '5fps.gif', '1fps.gif'].map((ext) =>
      join(frames, `late.${ext}`),
    );
    const [mp4 = '', webm = '', gif = '', slowGif = '', slowestGif = ''] = files;
    await rec.toVideo(mp4);
    await rec.toVideo(webm);
    await rec.toGif(gif);
    await rec.toGif(slowGif, { fps: 5 });
    await rec.toGif(slowestGif, { fps: 1 });

    expect(await Promise.all(files.map(lastColor))).toEqual(files.map(() => 'blue'));
    expect(rec.durationMs).toBe(1000);
  });

  it('shows all of a page that changes size on the way', async () => {
    const { page, human, paintBlue } = await redPage();
    const rec = await human.record({ quality: 'fast' }, async () => {
      await human.sleep(1000);
      await page.setViewportSize({ width: 600, height: 300 });
      await paintBlue();
      await human.sleep(1000);
      await page.setViewportSize({ width: 375, height: 667 });
      await human.sleep(1000);
    });
    await page.context().close();

    for (const ext of ['mp4', 'webm', 'gif']) {
      const path = join(dir, `resized.${ext}`);
      await rec.save(path);
      const video = await probe(path);
      expectDuration(video, rec.durationMs);
      // Room for the widest and for the tallest, so that nothing is resampled.
      expect([video.width, video.height], ext).toEqual([600, 668]);
      expect(await colorAt(path, 500), ext).toBe('red');
      expect(await colorAt(path, 1600), ext).toBe('blue');
      expect(await colorAt(path, rec.durationMs - 300), ext).toBe('blue');
    }
    await rec.dispose();
  });

  it('starts on the page it was asked to open, and says where that is', async () => {
    const page = await browser.newPage();
    const human = await createHuman(page, { cursor: false });
    const url = 'data:text/html,<body style="background:rgb(220,0,0)"></body>';
    const rec = await human.record({ url, quality: 'fast' }, () => human.sleep(400));
    await page.close();

    const path = join(dir, 'opened.mp4');
    await rec.toVideo(path);
    expect(await colorAt(path, 0)).toBe('red');
    expect(rec.timeline.events[0]).toEqual({
      type: 'goto',
      params: { url },
      tMs: 0,
      durationMs: 0,
    });
    await rec.dispose();
  });

  it('replaces a file only with a finished one', async () => {
    const { rec } = await recordRedThenBlue();
    const folder = join(dir, 'replaced');
    await mkdir(folder);
    const path = join(folder, 'take.mp4');
    await writeFile(path, 'the last good take');

    // An encoder setting that does not exist, so ffmpeg opens its output and fails.
    const broken = { tune: 'nothing' as 'animation' };
    await expect(rec.toVideo(path, broken)).rejects.toThrow('ffmpeg exited');
    await expect(rec.toVideo(join(folder, 'new.mp4'), broken)).rejects.toThrow('ffmpeg exited');
    expect(await readFile(path, 'utf8')).toBe('the last good take');
    expect(await readdir(folder)).toEqual(['take.mp4']);

    // Through a link, to the file it stands for.
    await symlink(path, join(folder, 'link.mp4'));
    await rec.toVideo(join(folder, 'link.mp4'));
    expectDuration(await probe(path), rec.durationMs);
    expect(await readlink(join(folder, 'link.mp4'))).toBe(path);
    expect((await readdir(folder)).sort()).toEqual(['link.mp4', 'take.mp4']);
    await rec.dispose();
  });

  it('takes any filename, also one that looks like a protocol', async () => {
    const { rec } = await recordRedThenBlue();
    const before = process.cwd();
    process.chdir(dir);
    try {
      for (const name of ['take:1.mp4', '2026-01-31T10:30.gif']) {
        expect(await rec.save(name)).toBe(name);
        expectDuration(await probe(join(dir, name)), rec.durationMs);
      }
    } finally {
      process.chdir(before);
    }
    await rec.dispose();
  });

  it('scales a GIF to the width asked for', async () => {
    const { rec } = await recordRedThenBlue();
    const path = join(dir, 'scaled.gif');
    await rec.toGif(path, { width: 120, fps: 10 });
    expect((await probe(path)).width).toBe(120);
    await rec.dispose();
  });

  it('encodes at the quality it was recorded with, unless told otherwise', async () => {
    const { page, human } = await redPage();
    const rec = await human.record({ quality: 'fast' }, () => human.sleep(200));
    await page.context().close();

    // x264 writes its settings into the stream, so the file itself says how
    // it was encoded.
    const crfOf = async (path: string): Promise<string | undefined> =>
      /crf=([\d.]+)/.exec((await readFile(path)).toString('latin1'))?.[1];

    await rec.toVideo(join(dir, 'default.mp4'));
    expect(await crfOf(join(dir, 'default.mp4'))).toBe('23.0');
    await rec.toVideo(join(dir, 'explicit.mp4'), { quality: 'standard' });
    expect(await crfOf(join(dir, 'explicit.mp4'))).toBe('20.0');
    await rec.dispose();
  });
});
