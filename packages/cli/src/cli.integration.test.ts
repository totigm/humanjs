import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ffmpegStatic from 'ffmpeg-static';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * The command itself: the built bin, in a process of its own, against a page
 * served from here. What a person or a CI job gets from it is an exit code,
 * some lines of text and some files, so those are what is checked.
 */

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js');

interface Run {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs a program to its end, in `cwd`. */
function exec(
  command: string,
  args: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string>> = {},
): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      // Its temp files go where the test can see whether any were left.
      env: { ...process.env, TMPDIR: join(cwd, 'tmp'), TMP: join(cwd, 'tmp'), ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

/** Width, height and length of a video or GIF, from ffmpeg's own report. */
async function probe(path: string) {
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

/** Brightness (0-255) of one spot of a frame, `x` and `y` as fractions. */
async function brightnessAt(path: string, x: number, y: number): Promise<number> {
  const image = join(dirname(path), 'spot.txt');
  await exec(
    ffmpegStatic as string,
    [
      ...['-v', 'error', '-y', '-i', path, '-ss', '1', '-frames:v', '1'],
      ...['-vf', `crop=4:4:iw*${x}:ih*${y},scale=1:1,format=gray`, '-f', 'rawvideo', image],
    ],
    dirname(path),
  );
  return (await readFile(image))[0] ?? Number.NaN;
}

const PAGE = `<!doctype html><title>page</title>
<body style="margin:0;background:#fff"><main style="padding:120px 20px">
<h1>Short page</h1><a href="#more">A link</a></main></body>`;

describe('humanjs', () => {
  let server: Server;
  /** `localhost:1234`, without a scheme, the way a person types it. */
  let host: string;
  let cwd: string;

  beforeAll(async () => {
    server = createServer((request, response) => {
      // The strictest policy a page can have: nothing may be added to it.
      if (request.url === '/strict') {
        response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'none'");
      }
      response.setHeader('Content-Type', 'text/html');
      response.end(PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
    host = `localhost:${(server.address() as AddressInfo).port}`;
    if (!existsSync(BIN)) throw new Error(`${BIN} is missing: build the package first`);
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'humanjs-cli-test-'));
    await mkdir(join(cwd, 'tmp'));
  });

  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  const humanjs = (...args: string[]): Promise<Run> =>
    exec(process.execPath, [BIN, ...args, '--headless'], cwd);

  /** Runs it, and fails with what it printed unless it ended with `code`. */
  async function expectExit(code: number, ...args: string[]): Promise<Run> {
    const run = await humanjs(...args);
    expect(run, `humanjs ${args.join(' ')}`).toMatchObject({ code });
    return run;
  }

  describe('a command that was typed wrong', () => {
    it.each([
      [['demo'], /needs a URL/],
      [['demo', 'http://'], /not a URL/],
      [['demo', 'not a url'], /not a URL/],
      [['demo', 'example.com', '--record', 'clip.avi'], /not supported/],
      [['demo', 'example.com', '--record'], /needs a value/],
      [['demo', 'example.com', '--reduced-motion=no'], /--reduced-motion/],
      [['demo', 'example.com', '--viewport', 'big'], /WIDTHxHEIGHT/],
      [['demo', 'example.com', '--turbo'], /Unknown flag/],
      [['compare', 'example.com', '--record', 'flow.json'], /\.mp4, \.webm or \.gif/],
      [['run', 'missing.ts'], /not found/],
      [['replay', 'missing.json'], /not found/],
      [['dance'], /Unknown command/],
    ])('humanjs %j exits 2 and says why', async (args, reason) => {
      const { stderr } = await expectExit(2, ...args);
      expect(stderr).toMatch(reason);
      // One thing to fix, not a crash report.
      expect(stderr).not.toMatch(/^\s+at /m);
    });
  });

  it('finds out that it cannot write a video before it opens a browser', async () => {
    const run = await exec(
      process.execPath,
      [BIN, 'demo', host, '--record', 'tour.mp4', '--headless'],
      cwd,
      // Neither is there: a browser that was looked for would be mentioned.
      { FFMPEG_PATH: join(cwd, 'no-ffmpeg'), PLAYWRIGHT_BROWSERS_PATH: join(cwd, 'no-browsers') },
    );
    // The machine is what needs fixing, so this is not a usage error.
    expect(run.code).toBe(1);
    expect(run.stderr.trim().split('\n')).toEqual([expect.stringContaining('FFMPEG_PATH')]);
  });

  it('records a session, and replays it at the speed it was recorded at', async () => {
    await expectExit(0, 'demo', host, '--record', 'flow.json', '--speed', 'instant');
    const timeline = JSON.parse(await readFile(join(cwd, 'flow.json'), 'utf8'));
    expect(timeline.speed).toBe('instant');
    expect(timeline.events.map((event: { type: string }) => event.type)).toContain('hover');

    const passed = await expectExit(0, 'replay', 'flow.json');
    expect(passed.stdout).toContain('(careful, instant)');
    expect(passed.stdout).toContain('PASS');

    // The page changed and the element is gone: what a replay is for.
    const broken = JSON.stringify(timeline).replaceAll('a[href] >> nth=0', '#gone');
    await writeFile(join(cwd, 'broken.json'), broken);
    const failed = await expectExit(1, 'replay', 'broken.json', '--timeout', '500');
    expect(failed.stdout).toMatch(/FAIL {2}step \d+ of \d+ \(hover\)/);
  });

  describe('run flow.ts, with no project set up', () => {
    // Without `"type": "module"` in reach, Node takes a `.ts` for CommonJS and
    // loads it another way. That is the normal case in a folder made to try
    // this in, and in most projects that have a package.json.
    it.each([
      ['no package.json', null],
      ['a package.json that says nothing about modules', '{ "name": "mine" }'],
      ['an ESM package', '{ "type": "module" }'],
    ])('works next to %s', async (_, manifest) => {
      if (manifest !== null) await writeFile(join(cwd, 'package.json'), manifest);
      await writeFile(join(cwd, 'greeting.ts'), "export const greeting: string = 'flow ran';");
      await writeFile(
        join(cwd, 'flow.ts'),
        `import { greeting } from './greeting';
        export default async (human: { goto(url: string): Promise<void> }) => {
          await human.goto('http://${host}');
          console.log(greeting);
        };`,
      );
      const { stdout } = await expectExit(0, 'run', 'flow.ts');
      expect(stdout.trim()).toBe('flow ran');
    });
  });

  it('says what it did when there is nothing recorded to show for it', async () => {
    const { stdout } = await expectExit(0, 'demo', `http://${host}`, '--speed', 'instant');
    expect(stdout).toMatch(/^toured http:\/\/localhost:\d+ at 1280×800 in [\d.]+s$/m);
  });

  describe.each([
    ['without --record', []],
    ['with --record', ['--record', 'out.json']],
  ])('run %s', (_, record) => {
    it('gives up on an action after --timeout', async () => {
      await writeFile(
        join(cwd, 'flow.ts'),
        "export default async (human: any) => { await human.click('#not-there'); };",
      );
      const { stderr } = await expectExit(1, 'run', 'flow.ts', '--timeout', '400', ...record);
      expect(stderr).toContain('Timeout 400ms exceeded');
    });

    it('applies the media flags before the page loads', async () => {
      await writeFile(
        join(cwd, 'flow.ts'),
        `export default async (human: any, page: any) => {
          await human.goto('http://${host}');
          const on = await page.evaluate(() =>
            ['(prefers-color-scheme: dark)', '(prefers-reduced-motion: reduce)', '(forced-colors: active)']
              .filter((query) => matchMedia(query).matches));
          console.log(on.join(' '));
        };`,
      );
      const flags = ['--color-scheme', 'dark', '--reduced-motion', '--forced-colors'];
      const { stdout } = await expectExit(0, 'run', 'flow.ts', ...flags, ...record);
      expect(stdout).toContain(
        '(prefers-color-scheme: dark) (prefers-reduced-motion: reduce) (forced-colors: active)',
      );
    });
  });

  describe('over several sizes', () => {
    const sweep = ['--viewport', '800x600,375x667', '--speed', 'instant'];

    it('demo writes one recording per size', async () => {
      await expectExit(0, 'demo', host, '--record', 'tour.json', ...sweep);
      expect((await readdir(cwd)).sort()).toEqual([
        'tmp',
        'tour-375x667.json',
        'tour-800x600.json',
      ]);
    });

    it('check keeps the screenshots of every size', async () => {
      const { stdout } = await expectExit(0, 'check', host, ...sweep);
      const conditions = ['baseline.png', 'dark.png', 'forced-colors.png', 'reduced-motion.png'];
      for (const size of ['800x600', '375x667']) {
        const folder = join('humanjs-check', size);
        expect((await readdir(join(cwd, folder))).sort()).toEqual(conditions);
        expect(stdout).toContain(join(folder, 'dark.png'));
      }
    });

    it('compare writes one video per size, also without --record', async () => {
      await expectExit(0, 'compare', host, ...sweep);
      expect((await readdir(cwd)).sort()).toEqual([
        'humanjs-compare-375x667.mp4',
        'humanjs-compare-800x600.mp4',
        'tmp',
      ]);
      // Two lanes side by side, each a pixel short of its odd side.
      expect(await probe(join(cwd, 'humanjs-compare-375x667.mp4'))).toMatchObject({
        width: 748,
        height: 666,
      });
    });
  });

  it('check writes straight into its folder for a single size', async () => {
    await expectExit(0, 'check', host, '--out', 'shots');
    expect(await readdir(join(cwd, 'shots'))).toContain('baseline.png');
  });

  it('compare labels its lanes under a strict CSP, in a folder that did not exist', async () => {
    const output = join('new', 'folder', 'clip.gif');
    const { stdout } = await expectExit(0, 'compare', `${host}/strict`, '--record', output);
    expect(stdout).toContain(output);

    const clip = await probe(join(cwd, output));
    expect(clip.width).toBeLessThanOrEqual(1200);
    // The humanized lane decides how long it is, and it takes its time.
    expect(clip.seconds).toBeGreaterThan(2);
    // A dark label on top of each white page. The middle is where the page
    // shows, below the label and clear of the text.
    for (const lane of [0.02, 0.52]) {
      expect(await brightnessAt(join(cwd, output), lane, 0.01)).toBeLessThan(60);
      expect(await brightnessAt(join(cwd, output), lane, 0.9)).toBeGreaterThan(200);
    }
    // Lanes, palettes and frames were only ever intermediates.
    expect(await readdir(join(cwd, 'tmp'))).toEqual([]);
  });
});
