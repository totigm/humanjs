import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { blend, createHuman, type KeyOrChord } from '../index';
import { generateHumanJS, generatePlaywrightTest } from './codegen';
import type { Timeline, TimelineEvent } from './index';

/**
 * "Record this flow and save it as a test" is only true if the test compiles
 * and passes. So this records a flow that uses every primitive, exports it both
 * ways, and hands the files to the tools a user has: `tsc --strict`, and
 * Playwright Test, against this package as it is published.
 */

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const PACKAGE = fileURLToPath(new URL('../..', import.meta.url));
const require = createRequire(import.meta.url);

const PAGE = `<!doctype html><html><head><title>Fixture</title></head>
<body style="margin:0;height:3000px">
  <h1 id="title">Order form</h1>
  <button id="menu">Menu</button> <button id="add">Add</button> <span id="count">0</span>
  <input id="name" value="Ms"><input id="greeting" value="Dear "><input id="phone"><input id="note"><input id="old" value="old">
  <input id="password" type="password">
  <div id="rich" contenteditable style="min-height:20px;border:1px solid"></div>
  <input id="agree" type="checkbox"><input id="news" type="checkbox" checked>
  <select id="size"><option value="s">Small</option><option value="m">Medium</option></select>
  <select id="extras" multiple><option>a</option><option>b</option><option>c</option></select>
  <input id="file" type="file">
  <div id="knob" style="width:40px;height:40px;background:teal"></div>
  <div id="log" style="width:200px;height:80px;overflow:auto"><p style="height:900px">Log</p></div>
  <button id="send">Send</button>
  <script>
    const by = (id) => document.getElementById(id);
    let menus = 0, drags = 0, hovers = 0, keys = [];
    by('menu').addEventListener('contextmenu', (e) => { e.preventDefault(); menus++; });
    by('menu').addEventListener('mouseenter', () => { hovers++; });
    by('knob').addEventListener('mousedown', () => { drags++; });
    by('add').addEventListener('click', () => { by('count').textContent++; });
    by('phone').addEventListener('input', (e) => {
      e.target.value = e.target.value.replace(/^(\\d{3})(\\d+)$/, '($1) $2');
    });
    document.addEventListener('keydown', (e) => { if (e.target.id === 'note') keys.push(e.code); });
    by('send').addEventListener('click', () => {
      const state = {
        menus, drags, hovered: hovers > 0, keys, count: by('count').textContent,
        // Not the greeting: text typed into text lands at the caret, and where a
        // click leaves that is one thing instant mode does not reproduce.
        fields: [...document.querySelectorAll('input:not(#greeting)')].map((i) =>
          i.type === 'file' ? [...i.files].map((f) => f.name) : i.type === 'checkbox' ? i.checked : i.value),
        rich: by('rich').textContent,
        options: [...document.querySelectorAll('option')].map((o) => o.selected),
        log: by('log').scrollTop,
      };
      fetch('/sent', { method: 'POST', body: JSON.stringify(state), keepalive: true });
    });
  </script>
</body></html>`;

/** Runs a Node script and returns its output, whatever the exit code. */
function node(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv = {}) {
  return new Promise<{ code: number; output: string }>((resolve) => {
    // Vitest's own variables would tell Playwright Test it is inside a test.
    const { VITEST, VITEST_POOL_ID, VITEST_WORKER_ID, NODE_OPTIONS, ...inherited } = process.env;
    execFile(
      process.execPath,
      [...args],
      { cwd, env: { ...inherited, ...env }, maxBuffer: 10_000_000 },
      (error, stdout, stderr) =>
        resolve({ code: error ? Number(error.code ?? 1) : 0, output: `${stdout}${stderr}` }),
    );
  });
}

describe('exported code (integration)', () => {
  let browser: Browser;
  let server: Server;
  let origin: string;
  let project: string;
  let timeline: Timeline;
  /** What the page reported each time the flow reached its last click. */
  const sent: unknown[] = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      if (request.url !== '/sent') {
        response.setHeader('content-type', 'text/html').end(PAGE);
        return;
      }
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        sent.push(JSON.parse(body));
        response.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    project = await createProject();
    browser = await chromium.launch({ headless: true });
    timeline = await recordEverything();
  });

  afterAll(async () => {
    await browser?.close();
    server?.closeAllConnections();
    server?.close();
    if (project) await rm(project, { recursive: true, force: true });
  });

  /**
   * A user's project with this package installed: the files `npm publish` would
   * send, built from the current source, next to its dependencies.
   */
  async function createProject(): Promise<string> {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'humanjs-exports-')));
    const installed = join(root, 'node_modules', '@humanjs', 'playwright');
    await mkdir(installed, { recursive: true });
    const build = await node(
      [
        join(dirname(require.resolve('tsup/package.json')), 'dist/cli-default.js'),
        '--out-dir',
        join(installed, 'dist'),
      ],
      PACKAGE,
    );
    expect(build, build.output).toMatchObject({ code: 0 });
    await cp(join(PACKAGE, 'package.json'), join(installed, 'package.json'));

    for (const name of [
      '@humanjs/core',
      '@playwright/test',
      '@types/node',
      'ffmpeg-static',
      'playwright',
    ]) {
      const link = join(root, 'node_modules', name);
      await mkdir(dirname(link), { recursive: true });
      await symlink(await packageRoot(name), link, 'junction');
    }
    await writeFile(join(root, 'package.json'), '{ "type": "module" }');
    await writeFile(join(root, 'notes.txt'), 'attached');
    return root;
  }

  async function packageRoot(name: string): Promise<string> {
    for (const from of [PACKAGE, join(PACKAGE, '../..')]) {
      const found = await realpath(join(from, 'node_modules', name)).catch(() => null);
      if (found) return found;
    }
    throw new Error(`${name} is not installed`);
  }

  /** Every primitive once, and the shapes of arguments that export differently. */
  async function recordEverything(): Promise<Timeline> {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const human = await createHuman(page, {
      personality: blend('careful', 'fast', 0.5),
      seed: 42,
      speed: 'fast',
      cursor: false,
    });
    const recording = await human.record(
      { video: false, name: "everything, at 'once'" },
      async () => {
        await human.goto(`${origin}/first`);
        await human.goto(`${origin}/second`);
        await human.goBack();
        await human.goForward();
        await human.reload();

        await human.read('#title', { kind: 'scan' });
        await human.read({ words: 3 });
        await human.sleep(20);
        await human.hover('#menu');
        await human.move({ x: 400.5, y: 300 });
        await human.click(page.getByRole('button', { name: 'Add' }));
        await human.doubleClick('#add');
        await human.rightClick('#menu');
        await human.click('#cookie-banner >> visible=true').catch(() => undefined);

        await human.clear('#name');
        await human.type('#name', 'Lovelace');
        await human.type('#greeting', 'Ada');
        await human.type('#phone', '5551234');
        await human.paste('#note', 'it\'s \\ "quoted"');
        await human.press('Shift+ArrowLeft');
        await human.press('NumpadAdd' as KeyOrChord);
        await human.type('#password', 'hunter2');
        await human.type('#rich', 'bold words');
        await human.clear('#old');

        await human.check('#agree');
        await human.uncheck(page.locator('#news'));
        await human.selectOption('#size', { label: 'Medium' });
        await human.selectOption('#extras', ['a', 'c']);
        await human.upload('#file', join(project, 'notes.txt'));
        await human.selectText('#title', { text: 'form' });

        await human.scroll('end', { within: '#log', withPauses: false });
        await human.scroll({ by: 200 });
        await human.scroll('top');
        await human.drag('#knob', { x: 300, y: 300 });
        await human.click('#send');
      },
    );
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await context.close();

    // What only the generator's editor adds.
    const event = (type: string, params: Record<string, unknown>): TimelineEvent => ({
      type,
      params,
      tMs: 0,
      durationMs: 0,
    });
    const events = recording.timeline.events.map((e) =>
      e.params.target === '#password'
        ? { ...e, params: { ...e.params, secret: 'FORM_PASSWORD' } }
        : e,
    );
    return {
      ...recording.timeline,
      events: [
        ...events,
        event('assert', { kind: 'visible', target: '#title', label: 'Still there' }),
        event('assert', { kind: 'text', target: '#count', value: '3' }),
        event('assert', { kind: 'url', value: `${origin}/second` }),
      ],
    };
  }

  it('type-checks under tsc --strict', async () => {
    const files = {
      'flow.spec.ts': generatePlaywrightTest(timeline),
      'flow-options.spec.ts': generatePlaywrightTest(timeline, {
        keepSleeps: true,
        steps: true,
        baseUrl: true,
      }),
      'flow.ts': generateHumanJS(timeline),
      // Nothing that needs an assertion, a helper or a type: no unused import either.
      'small.spec.ts': generatePlaywrightTest({ ...timeline, events: timeline.events.slice(0, 1) }),
    };
    for (const [name, code] of Object.entries(files)) await writeFile(join(project, name), code);
    const { code, output } = await node(
      [
        join(dirname(require.resolve('typescript/package.json')), 'bin/tsc'),
        ...['--strict', '--noEmit', '--noUnusedLocals', '--noUnusedParameters'],
        ...['--target', 'es2022', '--module', 'nodenext', '--types', 'node', '--skipLibCheck'],
        ...Object.keys(files),
      ],
      project,
    );
    expect(output).toBe('');
    expect(code).toBe(0);
  });

  it('passes in Playwright Test, and does what was recorded', async () => {
    await writeFile(join(project, 'flow.spec.ts'), generatePlaywrightTest(timeline));
    await writeFile(
      join(project, 'playwright.config.ts'),
      "export default { testMatch: 'flow.spec.ts', reporter: 'line', timeout: 60_000 };",
    );
    const cli = join(await packageRoot('@playwright/test'), 'cli.js');
    // In CI the exported test runs instant; at a desk, at the recorded speed.
    for (const CI of ['1', '']) {
      sent.length = 1;
      const { code, output } = await node([cli, 'test'], project, { CI, FORM_PASSWORD: 'hunter2' });
      expect(output).toContain('1 passed');
      expect(code).toBe(0);
      await vi.waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[1]).toEqual(sent[0]);
    }

    const { code, output } = await node([cli, 'test'], project, { CI: '1', FORM_PASSWORD: '' });
    expect(code).toBe(1);
    expect(output).toContain('Set the FORM_PASSWORD environment variable');
  });
});
