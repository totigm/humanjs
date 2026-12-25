import { spawn } from 'node:child_process';
import { once } from 'node:events';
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

/**
 * Brightness (0-255) of one spot of a frame, `x` and `y` as fractions. The
 * frame one second in, unless `second` says otherwise.
 */
async function brightnessAt(path: string, x: number, y: number, second = 1): Promise<number> {
  const image = join(dirname(path), 'spot.txt');
  await exec(
    ffmpegStatic as string,
    [
      ...['-v', 'error', '-y', '-i', path, '-ss', String(second), '-frames:v', '1'],
      ...['-vf', `crop=4:4:iw*${x}:ih*${y},scale=1:1,format=gray`, '-f', 'rawvideo', image],
    ],
    dirname(path),
  );
  return (await readFile(image))[0] ?? Number.NaN;
}

/** Taller than the window, in its own colors, and as tall as the window at the top. */
const TALL_PAGE = `<!doctype html><title>tall</title><body style="margin:0;color:#fff">
<section style="background:#246;height:100vh">Hero</section>
<section style="background:#062;height:2000px">More</section></body>`;

/** Mostly noise, different on every load, above a line that has a dark theme. */
const RESTLESS_PAGE = `<!doctype html><title>restless</title><style>
body { margin: 0; background: #fff }
@media (prefers-color-scheme: dark) { body { background: #111 } }
canvas { display: block; width: 100vw; height: 80vh }</style><canvas width="300" height="200"></canvas>
<script>
const context = document.querySelector('canvas').getContext('2d');
const noise = context.createImageData(300, 200);
crypto.getRandomValues(noise.data.subarray(0, 60000));
crypto.getRandomValues(noise.data.subarray(60000, 120000));
crypto.getRandomValues(noise.data.subarray(120000, 180000));
crypto.getRandomValues(noise.data.subarray(180000));
for (let i = 3; i < noise.data.length; i += 4) noise.data[i] = 255;
context.putImageData(noise, 0, 0);
</script>`;

const PAGES: Readonly<Record<string, string>> = { '/tall': TALL_PAGE, '/restless': RESTLESS_PAGE };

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
      // Whoever asks for it waits until they give up.
      if (request.url === '/stuck') return;
      // `/status/503` is a page that is broken that way.
      const status = /^\/status\/(\d+)$/.exec(request.url ?? '')?.[1];
      if (status !== undefined) response.statusCode = Number(status);
      response.setHeader('Content-Type', 'text/html');
      response.end(PAGES[request.url ?? ''] ?? PAGE);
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
      [['check', 'example.com', '--record', 'a.gif'], /check does not use --record/],
      [['demo', 'example.com', '--record', '.gif'], /only an extension/],
      [['demo', 'example.com', '--record', 'tmp'], /not supported/],
      [['demo', 'example.com', '--record', join(BIN, 'a.gif')], /not a folder/],
      [['check', 'example.com', '--out', BIN], /Cannot write to the folder/],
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

  it('replays at the recorded size, with the variables and files it was given', async () => {
    const page =
      '<input id="key"><input id="file" type="file"><p id="size"></p>' +
      '<script>size.textContent = innerWidth + "x" + innerHeight</script>';
    const event = (type: string, params: object) => ({ type, params, tMs: 0, durationMs: 0 });
    const timeline = {
      name: 'flow',
      personality: 'careful',
      speed: 'instant',
      seed: null,
      durationMs: 3,
      viewport: { width: 640, height: 480 },
      events: [
        event('goto', { url: `data:text/html,${encodeURIComponent(page)}` }),
        event('type', { target: '#key', length: 3, secret: 'APP_KEY' }),
        event('upload', { target: '#file', files: '/somewhere/else/note.txt' }),
        event('assert', { kind: 'text', target: '#size', value: '640x480' }),
      ],
    };
    await writeFile(join(cwd, 'flow.json'), JSON.stringify(timeline));
    await writeFile(join(cwd, 'note.txt'), 'hello');
    const replay = (...flags: string[]) => {
      const args = ['replay', 'flow.json', '--headless', '--upload-dir', '.', ...flags];
      return exec(process.execPath, [BIN, ...args], cwd, { APP_KEY: 'abc' });
    };

    const refused = await replay();
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain('--secret APP_KEY');

    expect((await replay('--secret', 'APP_KEY')).stdout).toContain('PASS  4 steps');
    // A size that was asked for wins, and the last step was recorded at another.
    const resized = await replay('--secret', 'APP_KEY', '--viewport', '800x600');
    expect(resized.stdout).toContain('expected text "640x480", got "800x600"');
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

  it('runs the flow it recorded, with nothing installed next to it', async () => {
    const first = ['demo', host, '--speed', 'instant', '--seed', 'a'];
    await expectExit(0, ...first, '--record', 'tour.ts');
    await expectExit(0, 'run', 'tour.ts', '--speed', 'instant', '--record', 'again.json');
    const { events } = JSON.parse(await readFile(join(cwd, 'again.json'), 'utf8'));
    const types = events.map((event: { type: string }) => event.type);
    expect(types).toEqual(['goto', 'sleep', 'read', 'sleep', 'hover', 'sleep']);
  });

  it('says what a flow left running, instead of just not ending', async () => {
    // It ends once it was reported, however long that takes on a busy machine.
    await writeFile(
      join(cwd, 'flow.ts'),
      `export default async () => {
        const timer = setTimeout(() => {}, 60_000);
        const { error } = console;
        console.error = (...said) => {
          error(...said);
          if (said.join().includes('still running')) clearTimeout(timer);
        };
      };`,
    );
    const { stderr } = await expectExit(0, 'run', 'flow.ts');
    expect(stderr).toContain('flow.ts is done, but a timer it started is still running');

    await writeFile(join(cwd, 'flow.ts'), 'export default async () => {};');
    expect((await expectExit(0, 'run', 'flow.ts')).stderr).toBe('');
  });

  it('refuses a program that is not a flow, without running it', async () => {
    await writeFile(join(cwd, 'program.ts'), "console.log('ran');");
    const { stdout, stderr } = await expectExit(2, 'run', 'program.ts');
    expect(stdout).toBe('');
    expect(stderr).toContain('npx tsx program.ts');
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

  it.each([
    ['run', "export default async () => { console.log('ran') };"],
    ['replay', '{ "events": [] }'],
  ])('%s does not record over the file it reads', async (command, content) => {
    const file = command === 'run' ? 'flow.ts' : 'flow.json';
    await writeFile(join(cwd, file), content);
    const { stderr } = await expectExit(2, command, file, '--record', join('.', 'tmp', '..', file));
    expect(stderr).toContain('would replace the file this command reads');
    expect(await readFile(join(cwd, file), 'utf8')).toBe(content);
  });

  describe('a page that answers with an error', () => {
    it('fails the check, and the report says why', async () => {
      const { stdout } = await expectExit(1, 'check', `${host}/status/503`);
      expect(stdout).toContain('The site answered 503');
    });

    it('is named by demo', async () => {
      const args = ['demo', `${host}/status/404`, '--speed', 'instant'];
      expect((await expectExit(0, ...args)).stdout).toContain('The site answered 404');
      const recorded = await expectExit(0, ...args, '--record', 'flow.json');
      expect(recorded.stdout).toContain('The site answered 404');
    });

    it.each([
      ['without --record', []],
      ['with --record', ['--record', 'again.json']],
    ])('fails the replay at the step that opens it, %s', async (_, record) => {
      const goto = (path: string) => ({
        type: 'goto',
        params: { url: `http://${host}${path}` },
        tMs: 0,
        durationMs: 1,
      });
      const events = [goto('/'), goto('/status/500'), goto('/')];
      await writeFile(
        join(cwd, 'flow.json'),
        JSON.stringify({
          name: 'flow',
          personality: 'careful',
          speed: 'instant',
          seed: null,
          durationMs: 3,
          events,
        }),
      );
      const { stdout } = await expectExit(1, 'replay', 'flow.json', ...record);
      expect(stdout).toContain('The site answered 500');
      expect(stdout).toContain('FAIL  step 2 of 3 (goto)');
      expect(stdout).not.toMatch(/3 {2}goto/);
    });
  });

  it('explains a page that does not open in one line', async () => {
    // Nothing listens on a port that was just given back.
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const { port } = closed.address() as AddressInfo;
    await new Promise((resolve) => closed.close(resolve));
    for (const command of ['demo', 'check']) {
      const { stderr } = await expectExit(1, command, `127.0.0.1:${port}`);
      expect(stderr.trim().split('\n')).toEqual([
        expect.stringContaining('Is the server running?'),
      ]);
    }
  });

  describe('check', () => {
    /** What it says about one condition. */
    const verdict = (stdout: string, condition: string): string =>
      /\n +(.*)/.exec(stdout.slice(stdout.indexOf(`  ${condition}`)))?.[1] ?? '';

    it('sees forced colors on a page that scrolls, without stretching it', async () => {
      const { stdout } = await expectExit(0, 'check', `${host}/tall`, '--viewport', '800x600');
      expect(verdict(stdout, 'forced-colors')).toBe('renders differently from baseline');
      expect(verdict(stdout, 'dark')).toContain('identical to baseline');

      const image = join(cwd, 'humanjs-check', 'forced-colors.png');
      // The first section is as tall as the window, not as the page.
      const header = await readFile(image);
      expect([header.readUInt32BE(16), header.readUInt32BE(20)]).toEqual([800, 2600]);
      expect(await brightnessAt(image, 0.5, 0.1, 0)).toBeGreaterThan(200);
      expect(await brightnessAt(image, 0.5, 0.9, 0)).toBeGreaterThan(200);
    });

    it('answers for the rest of a page that is mostly animation', async () => {
      const { stdout } = await expectExit(0, 'check', `${host}/restless`);
      expect(stdout).toContain('left out of the comparison');
      expect(verdict(stdout, 'dark')).toBe('renders differently from baseline');
      expect(stdout).not.toContain('identical');
    });
  });

  // Windows ends a process without telling it.
  describe.skipIf(process.platform === 'win32')('interrupted', () => {
    /** Runs it, and sends `signal` a second after it asks `site` for something. */
    async function interrupt(
      signal: NodeJS.Signals,
      args: readonly string[],
      site = server,
      env: Readonly<Record<string, string>> = {},
    ): Promise<Run> {
      const child = spawn(process.execPath, [BIN, ...args, '--headless'], {
        cwd,
        env: { ...process.env, TMPDIR: join(cwd, 'tmp'), ...env },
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
      const code = once(child, 'close').then(([value]) => value as number | null);
      await once(site, 'request');
      await new Promise((resolve) => setTimeout(resolve, 1000));
      child.kill(signal);
      return { code: await code, stdout, stderr };
    }

    it.each([
      ['demo', '/', ['--record', 'tour.mp4'], 'SIGINT', 130],
      ['compare', '/', [], 'SIGTERM', 143],
      ['check', '/stuck', [], 'SIGHUP', 129],
    ] as const)('%s %s leaves nothing behind', async (command, path, flags, signal, code) => {
      const run = await interrupt(signal, [command, `${host}${path}`, ...flags]);
      expect(run).toMatchObject({ code, stderr: '' });
      expect(await readdir(join(cwd, 'tmp'))).toEqual([]);
      expect((await readdir(cwd)).filter((name) => /mp4/.test(name))).toEqual([]);
    });

    it('ends the browser download too', async () => {
      // The start of a file that never ends.
      const downloads = createServer((_, response) => {
        response.writeHead(200, { 'Content-Length': 100_000_000 });
        response.write('PK');
      });
      await new Promise<void>((resolve) => downloads.listen(0, '127.0.0.1', resolve));
      const connections = () =>
        new Promise<number>((resolve) => downloads.getConnections((_, count) => resolve(count)));
      try {
        const run = await interrupt('SIGTERM', ['demo', host], downloads, {
          HUMANJS_AUTO_INSTALL: 'true',
          PLAYWRIGHT_BROWSERS_PATH: join(cwd, 'browsers'),
          PLAYWRIGHT_DOWNLOAD_HOST: `http://127.0.0.1:${(downloads.address() as AddressInfo).port}`,
        });
        expect(run.code).toBe(143);
        await expect.poll(connections, { timeout: 5000 }).toBe(0);
      } finally {
        downloads.closeAllConnections();
        await new Promise((resolve) => downloads.close(resolve));
      }
    });
  });

  describe('over several sizes', () => {
    const sizes = ['--viewport', '800x600,375x667'];
    const sweep = [...sizes, '--speed', 'instant'];

    it('demo writes one recording per size', async () => {
      await expectExit(0, 'demo', host, '--record', 'tour.json', ...sweep);
      expect((await readdir(cwd)).sort()).toEqual([
        'tmp',
        'tour-375x667.json',
        'tour-800x600.json',
      ]);
    });

    it('check keeps the screenshots of every size', async () => {
      const { stdout } = await expectExit(0, 'check', host, ...sizes);
      const conditions = ['baseline.png', 'dark.png', 'forced-colors.png', 'reduced-motion.png'];
      for (const size of ['800x600', '375x667']) {
        const folder = join('humanjs-check', size);
        expect((await readdir(join(cwd, folder))).sort()).toEqual(conditions);
        expect(stdout).toContain(join(folder, 'dark.png'));
      }
    });

    it('compare writes one video per size, also without --record', async () => {
      await expectExit(0, 'compare', host, ...sizes);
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
