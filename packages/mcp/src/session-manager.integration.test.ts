import { execFileSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Timeline } from '@humanjs/playwright';
import { chromium } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { McpEnv } from './env';
import { connect, serve, type TestServer, type TestSite } from './testing';

const HOME = `<title>Home</title>
<button id="b" onclick="this.textContent = 'clicked ' + ++n">Go</button>
<input id="name">
<script>let n = 0</script>`;

/**
 * The button jumps 60px down while the cursor is on its way. Not on its first
 * move: Chromium 159 on Linux sends one by itself when the first page opens.
 */
const MOVING = `<button id="b" style="position: absolute; left: 300px; top: 200px">Go</button>
<script>let moves = 0; addEventListener('mousemove', () => { if (++moves === 5) b.style.top = '260px' })</script>`;

let site: TestSite;
let server: TestServer;

beforeAll(async () => {
  site = await serve({ '/': HOME, '/moving': MOVING });
});
afterAll(() => site.close());
afterEach(async () => {
  vi.restoreAllMocks();
  await server?.close();
});

async function start(env: Partial<McpEnv> = {}): Promise<TestServer> {
  server = await connect(env);
  return server;
}

/** The page behind the default session, to do to it what a user would. */
async function defaultPage() {
  const { value } = await server.sessions.run(undefined, async ({ page }) => page);
  return value;
}

describe('a session outlives a change of settings', () => {
  it('keeps a blended personality through a change of speed and a recording', async () => {
    const { call } = await start({ speed: 'fast' });
    await call('human_goto', { url: site.url });
    await call('human_set_personality', { blend: { a: 'careful', b: 'fast', ratio: 0.3 } });
    const blended = (await call('human_list_sessions')).text;
    expect(blended).toContain('careful+fast@0.30');

    await call('human_set_speed', { speed: 'fast' });
    expect(await call('human_click', { selector: '#b' })).toMatchObject({
      text: 'clicked #b',
      isError: false,
    });

    await call('human_start_recording', { video: false });
    await call('human_click', { selector: '#b' });
    await call('human_stop_recording', { filenames: ['take.json'] });
    expect((await call('human_click', { selector: '#b' })).isError).toBe(false);
    expect((await call('human_list_sessions')).text).toBe(blended);
  });

  it('leaves the cursor where it was', async () => {
    const { call, sessions } = await start({ speed: 'fast' });
    const cursor = async () =>
      (await sessions.run(undefined, async ({ human }) => human.cursorPosition)).value;
    await call('human_goto', { url: site.url });
    await call('human_click', { selector: '#b' });
    const left = await cursor();
    expect(left).not.toEqual({ x: 0, y: 0 });

    await call('human_set_speed', { speed: 'human' });
    expect(await cursor()).toEqual(left);
    await call('human_start_recording', { video: false });
    await call('human_stop_recording', { filenames: ['take.json'] });
    expect(await cursor()).toEqual(left);
  });
});

describe('a page that moves under the cursor', () => {
  it('is reported on the action it happened to, whatever rebuilt the Human before', async () => {
    const { call } = await start({ speed: 'fast' });
    await call('human_goto', { url: `${site.url}/moving` });
    await call('human_set_speed', { speed: 'human' });
    await call('human_set_speed', { speed: 'fast' });
    const moved = await call('human_click', { selector: '#b' });
    expect(moved.text).toMatch(/^clicked #b\nnote: the target moved 60px down/);
    expect((await call('human_click', { selector: '#b' })).text).toBe('clicked #b');
  });
});

describe('a session whose page is gone', () => {
  it('is replaced when it is the default one, and the answer says so', async () => {
    const { call } = await start();
    await call('human_goto', { url: site.url });
    await call('human_set_speed', { speed: 'fast' });
    await (await defaultPage()).close();

    const answer = await call('human_goto', { url: site.url });
    expect(answer.isError).toBe(false);
    expect(answer.text).toContain(`navigated to ${site.url}`);
    expect(answer.text).toContain('note: the browser session was restarted');
    expect(answer.text).toContain('its tab was closed');
    // Told once, and what the agent had configured still holds.
    expect((await call('human_page_text')).text).not.toContain('note:');
    expect((await call('human_list_sessions')).text).toContain('speed: fast');
  });

  it('tells an action that fails on the new page why the page is new', async () => {
    const { call } = await start({ actionTimeoutMs: 300 });
    await call('human_goto', { url: site.url });
    await (await defaultPage()).close();
    const answer = await call('human_click', { selector: '#b' });
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain('note: the browser session was restarted');
    expect(answer.text).toContain('about:blank');
  });

  it('recovers when the whole browser died', async () => {
    const { call } = await start();
    await call('human_goto', { url: site.url });
    const browser = (await defaultPage()).context().browser();
    const gone = new Promise((resolve) => browser?.once('disconnected', resolve));
    // As when the user quits the browser: it goes away on its own, without
    // Playwright having asked it to.
    for (const pid of childProcesses(/chrom|headless/i)) process.kill(pid, 'SIGKILL');
    await gone;
    const answer = await call('human_goto', { url: site.url });
    expect(answer.isError).toBe(false);
    expect(answer.text).toContain('the browser was closed');
    expect((await call('human_page_text')).text).toContain('Go');
  });

  it('recovers when the page crashed', async () => {
    const { call } = await start();
    await call('human_goto', { url: site.url });
    const page = await defaultPage();
    const crashed = new Promise((resolve) => page.once('crash', resolve));
    page.goto('chrome://crash').catch(() => undefined);
    await crashed;
    const answer = await call('human_goto', { url: site.url });
    expect(answer.isError).toBe(false);
    expect(answer.text).toContain('its page crashed');
  });

  it('names the way back for a session the agent created', async () => {
    const { call, sessions } = await start();
    await call('human_create_session', { id: 'buyer' });
    const { value: page } = await sessions.run('buyer', async (session) => session.page);
    await page.close();
    expect((await call('human_list_sessions')).text).not.toContain('buyer');
    const answer = await call('human_click', { selector: '#b', session: 'buyer' });
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain('Session "buyer" ended because its tab was closed');
    expect(answer.text).toContain('human_create_session');
    expect((await call('human_create_session', { id: 'buyer' })).isError).toBe(false);
  });

  it('gives back the recording that was open on it', async () => {
    const { call, outputDir } = await start();
    await call('human_goto', { url: site.url });
    await call('human_start_recording', { name: 'cut short', video: false });
    await call('human_click', { selector: '#b' });
    await (await defaultPage()).close();

    // Stopping it by name still works…
    const stopped = await call('human_stop_recording', { filenames: ['take.json'] });
    expect(stopped.isError).toBe(false);
    expect(await eventTypes(join(outputDir, 'take.json'))).toEqual(['click']);

    // …and so does carrying on without remembering that it was open.
    await call('human_goto', { url: site.url });
    await call('human_start_recording', { name: 'cut short', video: false });
    await call('human_click', { selector: '#b' });
    await (await defaultPage()).close();
    const next = await call('human_goto', { url: site.url });
    expect(next.text).toContain('a recording was open');
    const kept = (await readdir(outputDir)).find((name) => name.startsWith('cut-short-'));
    expect(next.text).toContain(kept);
  });
});

/** Long enough for the next call to count as sent after seeing the ones before. */
const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 1100));

describe('calls that arrive together', () => {
  it('share one browser when they are the first', async () => {
    const launch = vi.spyOn(chromium, 'launch');
    const { call } = await start();
    const answers = await Promise.all([
      call('human_goto', { url: site.url }),
      call('human_create_session', { id: 'one' }),
      call('human_create_session', { id: 'two' }),
      call('human_goto', { url: site.url, session: 'one' }),
      call('human_goto', { url: site.url, session: 'two' }),
    ]);
    expect(answers.map(({ isError }) => isError)).toEqual([false, false, false, false, false]);
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('run in order, and a recording holds exactly what was sent during it', async () => {
    const { call, outputDir } = await start({ speed: 'fast' });
    await Promise.all([
      call('human_goto', { url: site.url }),
      call('human_click', { selector: '#b' }),
      call('human_start_recording', { video: false }),
      call('human_type', { selector: '#name', value: 'ada' }),
      call('human_click', { selector: '#b' }),
      call('human_press', { key: 'Tab' }),
      call('human_stop_recording', { filenames: ['flow.json'] }),
      call('human_hover', { selector: '#b' }),
    ]);
    expect(await eventTypes(join(outputDir, 'flow.json'))).toEqual(['type', 'click', 'press']);
  });

  it('may end in closing the session, and start another', async () => {
    const { call, outputDir } = await start({ speed: 'fast' });
    const answers = await Promise.all([
      call('human_create_session', { id: 'buyer' }),
      call('human_goto', { url: site.url, session: 'buyer' }),
      call('human_start_recording', { video: false, session: 'buyer' }),
      call('human_click', { selector: '#b', session: 'buyer' }),
      call('human_stop_recording', { filenames: ['flow.json'], session: 'buyer' }),
      call('human_close_session', { id: 'buyer' }),
      call('human_create_session', { id: 'buyer' }),
      call('human_goto', { url: site.url, session: 'buyer' }),
    ]);
    expect(answers.filter(({ isError }) => isError)).toEqual([]);
    expect(answers[5]?.text).toBe('closed session "buyer"');
    expect(await eventTypes(join(outputDir, 'flow.json'))).toEqual(['click']);
  });

  it('do not hold up a session being closed later', async () => {
    const { call } = await start({ actionTimeoutMs: 0 });
    await call('human_goto', { url: site.url });
    // No timeout: this waits for an element that never comes.
    const stuck = call('human_click', { selector: '#never' });
    const behind = call('human_click', { selector: '#b' });
    await nextTurn();
    const closed = await call('human_close_session', { id: 'default' });
    expect(closed.text).toBe('closed session "default"');
    for (const answer of await Promise.all([stuck, behind])) {
      expect(answer.isError).toBe(true);
      expect(answer.text).toContain('was closed before this call finished');
    }
    expect((await call('human_goto', { url: site.url })).isError).toBe(false);
  });

  it('do not hold up a restart', async () => {
    const { call } = await start({ actionTimeoutMs: 0 });
    await call('human_goto', { url: site.url });
    const stuck = call('human_click', { selector: '#never' });
    expect((await call('human_restart_browser')).isError).toBe(false);
    expect((await stuck).isError).toBe(true);
    expect((await call('human_goto', { url: site.url })).isError).toBe(false);
  });

  it('can restart a browser that is still starting', async () => {
    const { call } = await start();
    const early = call('human_goto', { url: site.url });
    await call('human_restart_browser');
    expect((await early).isError).toBe(true);
    expect((await call('human_goto', { url: site.url })).isError).toBe(false);
    expect(childProcesses(/chrom|headless/i)).toHaveLength(1);
  });
});

describe('closing', () => {
  it('says when there was nothing to close', async () => {
    const { call } = await start();
    expect((await call('human_close_session', { id: 'ghost' })).text).toBe(
      'there is no open session "ghost"',
    );
  });

  it('comes back, and says what to do, when the browser hangs', async () => {
    const { call } = await start();
    await call('human_goto', { url: site.url });
    const browser = childProcesses(/chrom|headless/i);
    for (const pid of browser) process.kill(pid, 'SIGSTOP');
    try {
      const closed = await call('human_close_session', { id: 'default' });
      expect(closed.text).toMatch(/^closed session "default"\nnote: the browser is not responding/);
      expect(closed.text).toContain('human_restart_browser');
    } finally {
      for (const pid of browser) process.kill(pid, 'SIGCONT');
    }
  });

  it('saves an open recording, timeline and video, and says where', async () => {
    const { call, outputDir } = await start();
    await call('human_goto', { url: site.url });
    await call('human_start_recording', { name: 'demo', quality: 'fast' });
    await call('human_click', { selector: '#b' });
    const closed = await call('human_close_session', { id: 'default' });
    const files = (await readdir(outputDir)).sort();
    expect(files.map((name) => name.replace(/\d+/, 'N'))).toEqual(['demo-N.json', 'demo-N.mp4']);
    for (const name of files) expect(closed.text).toContain(name);
  });
});

/** Direct children of this process whose command matches. */
function childProcesses(command: RegExp): number[] {
  return execFileSync('ps', ['-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' })
    .split('\n')
    .flatMap((line) => {
      const [, pid, ppid, rest] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
      return Number(ppid) === process.pid && command.test(rest ?? '') ? [Number(pid)] : [];
    });
}

async function eventTypes(path: string): Promise<string[]> {
  const { events } = JSON.parse(await readFile(path, 'utf8')) as Timeline;
  return events.map(({ type }) => type);
}
