import { readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import type { Timeline } from '@humanjs/playwright';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { connect, serve, type TestServer, type TestSite, temporaryFolder } from './testing';

let site: TestSite;
let folder: string;
let server: TestServer | undefined;

beforeAll(async () => {
  site = await serve({
    '/': '<title>Home</title><p>home</p>',
    '/login': '<script>document.cookie = "who=ada; max-age=3600; path=/"</script>',
    '/me': '<p id="who"></p><script>who.textContent = document.cookie</script>',
    '/form': `<title>Form</title><textarea id="text"></textarea><button id="b">Go</button>
      <button id="later" disabled onclick="document.title = 'clicked'">Send</button>`,
  });
});
afterAll(() => site.close());
beforeEach(async () => {
  folder = await temporaryFolder();
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(folder, { recursive: true, force: true });
});

describe('persistence', () => {
  // `~/.humanjs` is where profiles go, so the tests need a home of their own.
  beforeEach(() => {
    vi.stubEnv('HOME', folder);
    vi.stubEnv('USERPROFILE', folder);
  });

  it('is pending only while the running browser is not the configured one', async () => {
    server = await connect();
    const { call } = server;
    await call('human_goto', { url: site.url });
    const enabled = await call('human_enable_persistence', { profile: 'work' });
    expect(enabled.text).toContain(join(folder, '.humanjs', 'profiles', 'work'));

    // Still the ephemeral browser: that is what gets reported, and named
    // sessions go on working in it.
    const before = (await call('human_browser_info')).text;
    expect(before).toContain('Mode: ephemeral');
    expect(before).toContain('Not applied yet: Mode: persistent profile');
    expect((await call('human_create_session', { id: 'second' })).isError).toBe(false);

    await call('human_restart_browser');
    await call('human_goto', { url: `${site.url}/login` });
    const after = (await call('human_browser_info')).text;
    expect(after).toContain('Mode: persistent profile');
    expect(after).not.toContain('Not applied yet');
    const refused = await call('human_create_session', { id: 'third' });
    expect(refused.text).toContain('single shared browser');

    // The profile is what survives; restarting again asks nothing more.
    await call('human_restart_browser');
    await call('human_goto', { url: `${site.url}/me` });
    expect((await call('human_page_text')).text).toContain('who=ada');
  });

  it('takes a name, never a path', async () => {
    server = await connect();
    const { call } = server;
    for (const profile of ['../other', join(folder, 'elsewhere'), '.', 'a/b']) {
      const answer = await call('human_enable_persistence', { profile, restartNow: true });
      expect(answer.isError, profile).toBe(true);
    }
    expect((await call('human_browser_info')).text).toContain('Mode: ephemeral');
    expect(await readdir(folder)).toEqual([]);
  });

  it('starts over on the same profile after its window was closed', async () => {
    const userDataDir = join(folder, 'profile');
    server = await connect({ browser: { mode: 'persistent', userDataDir } });
    const { call, sessions } = server;
    await call('human_goto', { url: `${site.url}/login` });
    await sessions.run(undefined, ({ page }) => page.context().close());
    const answer = await call('human_goto', { url: `${site.url}/me` });
    expect(answer.isError).toBe(false);
    expect(answer.text).toContain('note: the browser session was restarted');
    expect((await call('human_page_text')).text).toContain('who=ada');
  });
});

it('gives a new session a page of its own when the last one was closed while opening', async () => {
  const userDataDir = join(folder, 'profile');
  server = await connect({ browser: { mode: 'persistent', userDataDir } });
  const { call } = server;
  const launch = chromium.launchPersistentContext.bind(chromium);
  vi.spyOn(chromium, 'launchPersistentContext').mockImplementationOnce(async (...args) => {
    await nextTurn();
    await nextTurn();
    return launch(...args);
  });
  const early = call('human_goto', { url: site.url });
  await nextTurn();
  const closed = call('human_close_session', { id: 'default' });
  const next = call('human_goto', { url: site.url });
  expect((await early).text).toContain('was closed before this call finished');
  expect((await closed).isError).toBe(false);
  expect(await next).toMatchObject({ text: `navigated to ${site.url}`, isError: false });
  expect((await call('human_page_text')).text).toContain('home');
});

it('keeps the shared browser when a session that could not have it is closed', async () => {
  const userDataDir = join(folder, 'profile');
  server = await connect({ browser: { mode: 'persistent', userDataDir } });
  const { call } = server;
  await call('human_goto', { url: `${site.url}/form` });
  await call('human_type', { selector: '#text', value: 'half a form' });
  const [refused, closed] = await Promise.all([
    call('human_create_session', { id: 'second' }),
    call('human_close_session', { id: 'second' }),
  ]);
  expect(refused.text).toContain('single shared browser');
  expect(closed.text).toBe('there is no open session "second"');
  expect((await call('human_outline')).text).toContain('half a form');
});

describe('a browser the user started', () => {
  let users: Browser;
  let tab: Page;
  let port: number;

  beforeEach(async () => {
    port = await freePort();
    users = await chromium.launch({ args: [`--remote-debugging-port=${port}`] });
    tab = await (await users.newContext()).newPage();
    await tab.goto(`${site.url}/form`);
  });
  afterEach(() => users.close());

  const attach = async (speed: 'human' | 'fast' = 'fast') => {
    const cdpUrl = `http://127.0.0.1:${port}`;
    server = await connect({ browser: { mode: 'cdp', cdpUrl }, speed, actionTimeoutMs: 0 });
    return server;
  };

  /** Every way the server lets go of a browser. */
  const LEAVING: [string, (server: TestServer) => Promise<unknown>][] = [
    ['closing the session', ({ call }) => call('human_close_session', { id: 'default' })],
    ['a restart', ({ call }) => call('human_restart_browser')],
    ['the end of the server', ({ sessions }) => sessions.shutdown()],
  ];

  it('is left running, with its tabs, however we let go of it', async () => {
    const { call } = await attach();
    const other = await tab.context().newPage();
    for (const [, leave] of LEAVING) {
      await call('human_goto', { url: `${site.url}/form` });
      await leave(server as TestServer);
      expect(users.isConnected()).toBe(true);
      expect([tab.isClosed(), other.isClosed()]).toEqual([false, false]);
      expect(tab.url()).toBe(`${site.url}/form`);
    }
  });

  it.each(LEAVING)('is not typed into any more after %s', async (_, leave) => {
    const { call } = await attach('human');
    const typed = () => tab.locator('#text').inputValue();
    const text = 'a sentence long enough to be in the middle of it for quite a while';
    const typing = call('human_type', { selector: '#text', value: text });
    await vi.waitFor(async () => expect((await typed()).length).toBeGreaterThan(3), 10_000);
    await nextTurn();
    await leave(server as TestServer);
    expect((await typing).text).toContain('was closed before this call finished');

    const left = await typed();
    expect(left.length).toBeLessThan(text.length);
    await nextTurn();
    expect(await typed()).toBe(left);
  });

  it.each(LEAVING)('is not clicked in after %s', async (_, leave) => {
    const { call } = await attach();
    const waiting = call('human_click', { selector: '#later' });
    await nextTurn();
    await leave(server as TestServer);
    expect((await waiting).isError).toBe(true);

    await tab.locator('#later').evaluate((button) => button.removeAttribute('disabled'));
    await nextTurn();
    expect(await tab.title()).toBe('Form');
  });

  it('gives back what was recorded in it until we let go', async () => {
    const { call, outputDir } = await attach();
    await call('human_start_recording', { name: 'mine', quality: 'fast' });
    await call('human_click', { selector: '#b' });
    const waiting = call('human_click', { selector: '#later' });
    await nextTurn();
    const closed = await call('human_close_session', { id: 'default' });
    expect((await waiting).isError).toBe(true);
    const files = (await readdir(outputDir)).sort();
    expect(files.map((name) => name.replace(/-\d+/, '-N'))).toEqual(['mine-N.json', 'mine-N.mp4']);
    for (const name of files) expect(closed.text).toContain(name);
    const { events } = JSON.parse(
      await readFile(join(outputDir, files[0] as string), 'utf8'),
    ) as Timeline;
    expect(events[0]?.type).toBe('click');
  });

  it('can be used again after the tab crashed', async () => {
    const { call } = await attach();
    await call('human_page_text');
    const session = await tab.context().newCDPSession(tab);
    const crashed = new Promise((resolve) => tab.once('crash', resolve));
    session.send('Page.crash').catch(() => undefined);
    await crashed;
    // The server hears of it on a connection of its own, a moment later.
    await nextTurn();
    const answer = await call('human_goto', { url: site.url });
    expect(answer.text).toContain('its page crashed');
    expect(answer.isError).toBe(false);
    expect((await call('human_page_text')).text).toContain('home');
  });

  it('holds one connection to it at a time', async () => {
    const connect = vi.spyOn(chromium, 'connectOverCDP');
    const { call } = await attach();
    await call('human_page_text');
    await call('human_restart_browser');
    await call('human_page_text');
    await call('human_close_session', { id: 'default' });
    await call('human_page_text');
    const connections = await Promise.all(connect.mock.results.map(({ value }) => value));
    expect(connections.map((browser: Browser) => browser.isConnected())).toEqual([
      false,
      false,
      true,
    ]);
  });
});

/** Long enough for the next call to count as sent after seeing the ones before. */
const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 1100));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() =>
        address && typeof address === 'object' ? resolve(address.port) : reject(),
      );
    });
  });
}
