import { once } from 'node:events';
import { existsSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { openPersonsBrowser, type PersonsBrowser, type PersonsTab } from '@humanjs/testing';
import { chromium } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BIN, probe, type Run, type RunningProgram, start } from './testing';

/**
 * The built command with `--my-browser`, next to a Chromium that plays the
 * browser somebody has open. It gets a home folder in which that is the only
 * browser there is, and finds it there by itself.
 */

const MEDIA = [
  '(prefers-color-scheme: dark)',
  '(prefers-reduced-motion: reduce)',
  '(forced-colors: active)',
];

/** Tells the server what is done in it, and which of the media settings it started with. */
const PAGE = `<!doctype html><title>page</title>
<body style="margin:0;height:4000px"><h1>A heading</h1>
<a href="/other" target="_blank" style="position:fixed;bottom:40px;left:40px">A link</a>
<script>
const tell = (what) => fetch('/did/' + what);
window.settings = ${JSON.stringify(MEDIA)}.filter((query) => matchMedia(query).matches).length;
addEventListener('scroll', () => tell('scroll'), { once: true });
document.querySelector('a').addEventListener('mouseover', () => tell('hover'), { once: true });
</script></body>`;

describe('humanjs --my-browser', () => {
  let person: PersonsBrowser;
  let theirs: PersonsTab;
  let before: Awaited<ReturnType<PersonsBrowser['tabs']>>;
  let server: Server;
  let host: string;
  /** What was done in the page, in order. */
  let done: string[];
  let cwd: string;

  const tabs = async (browser = person) =>
    (await browser.tabs()).sort((a, b) => a.id.localeCompare(b.id));

  /** The id of the window that is not of the person, once there is one. */
  async function ourWindow(browser: PersonsBrowser, known: typeof before): Promise<string> {
    let ours: { id: string } | undefined;
    await expect
      .poll(async () => {
        ours = (await browser.tabs()).find(({ id }) => !known.some((tab) => tab.id === id));
        return ours;
      })
      .toBeDefined();
    return (ours as { id: string }).id;
  }

  /** Starts it. Without the home folder it would look for the browsers of whoever runs this. */
  const begin = (args: readonly string[], home: { env: PersonsBrowser['env'] } = person) =>
    start(process.execPath, [BIN, ...args], cwd, {
      ...home.env,
      // It has nothing to launch or to download.
      PLAYWRIGHT_BROWSERS_PATH: join(cwd, 'no-browsers'),
    });

  /** Runs it with the flag, and fails with what it printed unless it ended with `code`. */
  async function expectExit(code: number, ...args: string[]): Promise<Run> {
    const run = await begin([...args, '--my-browser']).ended;
    expect(run, `humanjs ${args.join(' ')}`).toMatchObject({ code });
    return run;
  }

  /** Waits until the page is open and something is going on in it. */
  async function untilItWorks(): Promise<void> {
    await once(server, 'request');
    await sleep(1000);
  }

  const flow = (body: string) =>
    writeFile(
      join(cwd, 'flow.ts'),
      // `--timeout` is for what the test is about, and not for a slow start.
      `export default async (human: any, page: any) => {
        await page.goto('http://${host}', { timeout: 30_000 });
        ${body}
      };`,
    );

  beforeAll(async () => {
    if (!existsSync(BIN)) throw new Error(`${BIN} is missing: build the package first`);
    server = createServer((request, response) => {
      const what = /^\/did\/(\w+)$/.exec(request.url ?? '')?.[1];
      if (what !== undefined) done.push(what);
      if (request.url === '/stuck') return;
      response.setHeader('Content-Type', 'text/html');
      response.end(PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
    host = `localhost:${(server.address() as AddressInfo).port}`;
    person = await openPersonsBrowser(chromium.executablePath());
    theirs = await person.openTab('data:text/html,<title>Theirs</title>');
  });

  afterAll(async () => {
    await person?.quit();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'humanjs-cli-mine-'));
    await mkdir(join(cwd, 'tmp'));
    done = [];
    before = await tabs();
  });

  // Whatever the test did.
  afterEach(async () => {
    expect(await tabs()).toEqual(before);
    expect(await theirs.evaluate('document.querySelectorAll("[data-humanjs-cursor]").length')).toBe(
      0,
    );
    // Scripts that were compiled stay for the next time.
    const temporary = await readdir(join(cwd, 'tmp'));
    expect(temporary.filter((name) => !name.startsWith('tsx-'))).toEqual([]);
    await rm(cwd, { recursive: true, force: true });
  });

  it('demo scrolls and hovers there, and says at which size', async () => {
    const { stdout, stderr } = await expectExit(0, 'demo', host, '--speed', 'fast');
    expect(done).toEqual(['scroll', 'hover']);
    const [, width, height] = /^toured http:\/\/localhost:\d+ at (\d+)×(\d+) in [\d.]+s\n$/.exec(
      stdout,
    ) ?? [stdout];
    const [realWidth, realHeight] = (await theirs.evaluate('[outerWidth, outerHeight]')) as [
      number,
      number,
    ];
    expect(Number(width)).toBe(realWidth);
    expect(Number(height)).toBeLessThanOrEqual(realHeight);
    expect(Number(height)).toBeGreaterThan(200);
    expect(stderr).toBe('✓ Connected to Chromium\n');
  });

  it('demo records the tour, and replay does it again at the size of the window', async () => {
    const recorded = await expectExit(0, 'demo', host, '--speed', 'fast', '--record', 'flow.json');
    expect(recorded.stdout).toBe('Recorded 12 actions to flow.json\n');
    const timeline = JSON.parse(await readFile(join(cwd, 'flow.json'), 'utf8'));
    const types = timeline.events.map(({ type }: { type: string }) => type);
    expect(types.filter((type: string) => type === 'scroll')).toHaveLength(3);
    expect(types).toContain('hover');

    // Neither is the size of the window there.
    timeline.viewport = { width: 640, height: 480 };
    await writeFile(join(cwd, 'flow.json'), JSON.stringify(timeline));
    done = [];
    const replayed = await expectExit(0, 'replay', 'flow.json', '--record', 'again.gif');
    expect(done).toEqual(['scroll', 'hover']);
    expect(replayed.stdout).toContain('PASS  12 steps');
    expect(replayed.stdout).not.toContain('Connected');
    expect(replayed.stderr).toBe('✓ Connected to Chromium\n');
    expect(await probe(join(cwd, 'again.gif'))).not.toMatchObject({ width: 640, height: 480 });
  });

  it('compare opens its windows one after the other, and connects once', async () => {
    const running = begin(['compare', host, '--my-browser']);
    let most = 0;
    let ended = false;
    const run = running.ended.finally(() => {
      ended = true;
    });
    while (!ended) {
      most = Math.max(most, (await tabs()).length);
      await sleep(50);
    }
    const { code, stdout, stderr } = await run;
    expect(code, stderr).toBe(0);
    expect(stdout).toContain('recording the Playwright lane');
    expect(stdout).toContain('humanjs-compare.mp4');
    expect(stderr).toBe('✓ Connected to Chromium\n');
    expect(most).toBe(before.length + 1);
    // Both lanes scrolled, and hovered the same link.
    expect(done).toEqual(['scroll', 'hover', 'scroll', 'hover']);
    const { width, height } = await probe(join(cwd, 'humanjs-compare.mp4'));
    expect(width / height).toBeGreaterThan(2);
  });

  describe('run', () => {
    it('gives the flow a page that has the flags from the start', async () => {
      await flow(`
        const [other] = await Promise.all([
          page.waitForEvent('popup', { timeout: 20_000 }),
          human.click('a'),
        ]);
        await other.waitForLoadState('load', { timeout: 30_000 });
        await page.waitForTimeout(300);
        const settings = (page: any) => page.evaluate((media: string[]) =>
          media.filter((query) => matchMedia(query).matches).length, ${JSON.stringify(MEDIA)});
        console.log(await page.evaluate('settings'), await settings(other));
        await human.click('#missing');
      `);
      const media = ['--color-scheme', 'dark', '--reduced-motion', '--forced-colors'];
      const run = await expectExit(1, 'run', 'flow.ts', '--timeout', '4000', ...media);
      expect(run.stdout).toBe('3 3\n');
      // It failed by itself, and that is what is told.
      expect(run.stderr).toContain('Timeout 4000ms exceeded');
      expect(run.stderr).toContain('flow.ts');
    });

    it('records the flow', async () => {
      await flow("await human.scroll('natural');");
      await expectExit(0, 'run', 'flow.ts', '--speed', 'fast', '--record', 'clip.mp4');
      expect((await probe(join(cwd, 'clip.mp4'))).seconds).toBeGreaterThan(0.2);
    });

    it.each([
      ['fails', "human.click('#missing'); await human.sleep(20_000);", 'Timeout 400ms exceeded'],
      ['is cut off by the end', "human.click('#missing');", 'has been closed'],
      [
        'throws',
        "setTimeout(() => { throw new Error('mine') }); await human.sleep(20_000);",
        'mine',
      ],
    ])('closes the window when something nobody waits for %s', async (_, body, reason) => {
      await flow(body);
      const run = await expectExit(1, 'run', 'flow.ts', '--timeout', '400');
      expect(run.stderr).toContain(reason);
    });

    it('lets the flow close the page itself', async () => {
      await flow("await page.close(); console.log('done');");
      expect(await expectExit(0, 'run', 'flow.ts')).toMatchObject({
        stdout: 'done\n',
        stderr: '✓ Connected to Chromium\n',
      });
    });
  });

  it.each(['page.context().close()', 'page.context().browser().close()'])(
    'closes the window when the flow calls %s',
    async (call) => {
      await flow(`await ${call}; console.log('done');`);
      expect(await expectExit(0, 'run', 'flow.ts')).toMatchObject({
        stdout: 'done\n',
        stderr: '✓ Connected to Chromium\n',
      });
    },
  );

  it('says in a line that a page does not open', async () => {
    const { stderr } = await expectExit(1, 'demo', 'localhost:1');
    expect(stderr).toMatch(/^✓ Connected to Chromium\nCould not open http:\/\/localhost:1.*\n$/);
  });

  describe.each([
    ['window', 'The window was closed before this was done.'],
    ['browser', 'Chromium was closed, or ended the connection, before this was done.'],
  ])('when the %s goes away halfway', (what, reason) => {
    /** Runs it, takes the window or the browser away, and tells how it ended and how long after. */
    async function lose(...args: string[]): Promise<Run & { readonly ms: number }> {
      const browser =
        what === 'window' ? person : await openPersonsBrowser(chromium.executablePath());
      try {
        const known = await tabs(browser);
        const { ended } = begin([...args, '--my-browser'], browser);
        const id = await ourWindow(browser, known);
        await untilItWorks();
        const start = performance.now();
        await (what === 'window' ? browser.closeTab(id) : browser.quit());
        const run = await ended;
        return { ...run, ms: performance.now() - start };
      } finally {
        if (browser !== person) await browser.quit();
      }
    }

    /** What a command prints when that is the only thing there is to say. */
    const said = { code: 1, stderr: `✓ Connected to Chromium\n${reason}\n` };

    it.each([
      ['demo', []],
      ['demo', ['--record', 'tour.mp4']],
      ['compare', []],
    ] as const)('%s %j says so', async (command, flags) => {
      expect(await lose(command, host, ...flags)).toMatchObject(said);
      expect(await readdir(cwd)).toEqual(['tmp']);
    });

    it('also when the page was still loading', async () => {
      expect(await lose('demo', `${host}/stuck`)).toMatchObject(said);
    });

    it.each([
      ['an action', "for (;;) await human.scroll('natural');"],
      ['waiting for a page', "await page.waitForURL('**/never');"],
      ['waiting for an event', "await page.waitForEvent('popup');"],
      ['an action that nobody waits for', "human.click('#missing'); await human.sleep(20_000);"],
    ])('run says so during %s', async (_, body) => {
      await flow(body);
      const run = await lose('run', 'flow.ts');
      expect(run).toMatchObject({ ...said, stdout: '' });
      expect(run.ms).toBeLessThan(10_000);
    });

    describe('replay', () => {
      const event = (type: string, params: object) => ({ type, params, tMs: 0, durationMs: 1 });
      const timeline = (...events: object[]) => {
        const settings = { personality: 'careful', speed: 'human', seed: null, durationMs: 1 };
        return writeFile(join(cwd, 'flow.json'), JSON.stringify({ ...settings, events }));
      };

      it('says it at the step', async () => {
        await timeline(event('goto', { url: `http://${host}/stuck` }));
        const { code, stdout } = await lose('replay', 'flow.json');
        expect(stdout).toContain(`  ✗  1  goto\n        ${reason}\n\n  FAIL  step 1 of 1`);
        expect(code).toBe(1);
      });

      it.each([[[]], [['--record', 'again.gif']]])(
        '%j does not wait for a pause to end',
        async (flags) => {
          await timeline(
            event('goto', { url: `http://${host}` }),
            event('sleep', { ms: 20_000 }),
            event('scroll', { target: 'natural' }),
          );
          const { code, stdout, stderr, ms } = await lose('replay', 'flow.json', ...flags);
          expect(stdout).toMatch(
            new RegExp(
              `\\n  ✓  1  goto\\n  ✗  2  sleep\\n {8}${reason}\\n\\n  FAIL  step 2 of 3 \\(sleep\\) · \\S+\\n$`,
            ),
          );
          expect(stderr).toBe('✓ Connected to Chromium\n');
          expect(code).toBe(1);
          expect(ms).toBeLessThan(10_000);
          expect((await readdir(cwd)).sort()).toEqual(['flow.json', 'tmp']);
        },
      );
    });
  });

  it('run does not wait for a pause to end when the browser is closed', async () => {
    const quitter = await openPersonsBrowser(chromium.executablePath());
    try {
      await flow("await human.sleep(20_000); console.log('still here');");
      const { ended } = begin(['run', 'flow.ts', '--my-browser'], quitter);
      await untilItWorks();
      const start = performance.now();
      await quitter.quit();
      expect(await ended).toEqual({
        code: 1,
        stdout: '',
        stderr:
          '✓ Connected to Chromium\n' +
          'Chromium was closed, or ended the connection, before this was done.\n',
      });
      expect(performance.now() - start).toBeLessThan(10_000);
    } finally {
      await quitter.quit();
    }
  });

  it('leaves no temporary folder of Playwright when the browser is closed', async () => {
    // It deletes the folder then, and tells nobody when that is done. Slowly, here.
    const slow = join(cwd, 'slow.mjs');
    await writeFile(
      slow,
      `import fs from 'node:fs';
      const { rm } = fs.promises;
      fs.promises.rm = (...args) =>
        new Promise((done) => setTimeout(done, 50)).then(() => rm(...args));`,
    );
    const quitter = await openPersonsBrowser(chromium.executablePath());
    try {
      const env = { ...quitter.env, NODE_OPTIONS: `--import=${pathToFileURL(slow).href}` };
      const { ended } = begin(['demo', host, '--my-browser'], { env });
      await untilItWorks();
      await quitter.quit();
      expect((await ended).code).toBe(1);
    } finally {
      await quitter.quit();
    }
  });

  it('run says after a pause that the window was closed in it', async () => {
    // A flow may close its page and do something else, so that alone is no reason to stop.
    await flow("await human.sleep(3000); await human.scroll('natural');");
    const { ended } = begin(['run', 'flow.ts', '--my-browser']);
    const id = await ourWindow(person, before);
    await untilItWorks();
    await person.closeTab(id);
    expect(await ended).toEqual({
      code: 1,
      stdout: '',
      stderr: '✓ Connected to Chromium\nThe window was closed before this was done.\n',
    });
  });

  describe('interrupted', () => {
    const interrupt = async ({ child, ended }: RunningProgram, signal: NodeJS.Signals) => {
      await untilItWorks();
      expect(await tabs()).toHaveLength(before.length + 1);
      child.kill(signal);
      return ended;
    };

    it.each([
      ['demo', ['--record', 'tour.mp4'], 'SIGINT', 130],
      ['compare', [], 'SIGTERM', 143],
      ['replay', [], 'SIGHUP', 129],
      ['replay', ['--record', 'again.gif'], 'SIGINT', 130],
      ['run', [], 'SIGINT', 130],
    ] as const)('%s %j leaves nothing behind on %s', async (command, flags, signal, code) => {
      const files = ['flow.json', 'flow.ts', 'tmp'];
      await flow("for (;;) await human.scroll('natural');");
      const event = (type: string, params: object) => ({ type, params, tMs: 0, durationMs: 1 });
      const events = [event('goto', { url: `http://${host}` }), event('sleep', { ms: 20_000 })];
      const settings = { personality: 'careful', speed: 'human', seed: null, durationMs: 2 };
      await writeFile(join(cwd, 'flow.json'), JSON.stringify({ ...settings, events }));
      const target = { demo: host, compare: host, replay: 'flow.json', run: 'flow.ts' }[command];

      const running = begin([command, target, '--my-browser', ...flags]);
      const run = await interrupt(running, signal);
      expect(run).toMatchObject({ code, stderr: '✓ Connected to Chromium\n' });
      expect(run.stdout).not.toMatch(/toured|✗|FAIL|closed/);
      expect((await readdir(cwd)).sort()).toEqual(files);
    });

    it('has time to clean up when npx passes on the Ctrl-C that the terminal also sent', async () => {
      const running = begin(['demo', host, '--my-browser']);
      await untilItWorks();
      running.child.kill('SIGINT');
      await sleep(5);
      running.child.kill('SIGINT');
      expect((await running.ended).code).toBe(130);
    });

    it('leaves a browser that hangs after two seconds', async () => {
      const running = begin(['demo', host, '--my-browser']);
      await untilItWorks();
      person.hang();
      try {
        const start = performance.now();
        running.child.kill('SIGINT');
        expect((await running.ended).code).toBe(130);
        const took = performance.now() - start;
        expect(took).toBeGreaterThan(1900);
        // Closing it takes ten seconds when nothing puts an end to it.
        expect(took).toBeLessThan(8000);
      } finally {
        person.recover();
      }
      // What it was asked for, it does now.
      await expect.poll(() => tabs()).toEqual(before);
      // Playwright deletes a folder of its own at the end, and did not get there.
      await rm(join(cwd, 'tmp'), { recursive: true });
      await mkdir(join(cwd, 'tmp'));
    });
  });

  describe('when it does not accept connections yet', () => {
    // The browser writes this file when the checkbox is ticked. There is no
    // way to tick it from a test, so the file is hidden instead.
    const profile =
      process.platform === 'darwin' ? 'Library/Application Support/Chromium' : '.config/chromium';
    const port = () => join(person.home, profile, 'DevToolsActivePort');
    const tick = () => rename(`${port()}-hidden`, port());

    beforeEach(() => rename(port(), `${port()}-hidden`));
    afterEach(() => tick().catch(() => undefined));

    const instructions =
      'Chromium is open, but it is not accepting connections yet.\n' +
      'In Chromium, open  chrome://inspect/#remote-debugging  and tick the checkbox.\n';

    it('says what to do, and goes on once it is done', async () => {
      const { output, ended } = begin(['demo', host, '--my-browser', '--speed', 'instant']);
      await expect.poll(() => output.stderr).toBe(instructions);
      expect(output.stdout).toBe('');
      await tick();
      const { code, stdout, stderr } = await ended;
      expect(code).toBe(0);
      expect(stdout).toMatch(/^toured .*\n$/);
      expect(stderr).toBe(`${instructions}✓ Connected to Chromium\n`);
    });

    it('leaves at once on Ctrl-C', async () => {
      const { child, output, ended } = begin(['demo', host, '--my-browser']);
      await expect.poll(() => output.stderr).toBe(instructions);
      const start = performance.now();
      child.kill('SIGINT');
      expect(await ended).toMatchObject({ code: 130, stdout: '', stderr: instructions });
      expect(performance.now() - start).toBeLessThan(1500);
    });
  });

  describe('when it cannot tell which browser', () => {
    /** A home folder in which these browsers look open. */
    async function homeWith(...profiles: readonly string[]) {
      const home = join(cwd, 'home');
      const settings = join(home, '.config');
      const folder =
        process.platform === 'darwin' ? join(home, 'Library', 'Application Support') : settings;
      await mkdir(folder, { recursive: true });
      for (const profile of profiles) {
        await mkdir(join(folder, profile), { recursive: true });
        await symlink(`here-${process.pid}`, join(folder, profile, 'SingletonLock'));
      }
      return { env: { HOME: home, XDG_CONFIG_HOME: settings } };
    }

    const names =
      process.platform === 'darwin' ? ['Google/Chrome', 'Vivaldi'] : ['google-chrome', 'vivaldi'];

    it('asks for the flag with a name', async () => {
      const { ended } = begin(['demo', host, '--my-browser'], await homeWith(...names));
      expect(await ended).toEqual({
        code: 1,
        stdout: '',
        stderr:
          '\nGoogle Chrome and Vivaldi are open. ' +
          'Say which one to use: --my-browser=chrome or --my-browser=vivaldi.\n',
      });
    });

    it('says that none is open, or not the one it was given', async () => {
      const home = await homeWith();
      const none = await begin(['demo', host, '--my-browser'], home).ended;
      expect(none.stderr).toBe('\nNo browser that HumanJS can use is open.\n');
      const other = await begin(['demo', host, '--my-browser=edge'], home).ended;
      expect(other.stderr).toBe('\nMicrosoft Edge is not open. Open it and try again.\n');
      expect([none.code, other.code]).toEqual([1, 1]);
    });
  });
});
