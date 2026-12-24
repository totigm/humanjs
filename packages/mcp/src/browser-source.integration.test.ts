import type { EventEmitter } from 'node:events';
import { readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { type Browser, chromium } from 'playwright';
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
  const launch = vi.spyOn(chromium, 'launchPersistentContext');
  const early = call('human_goto', { url: site.url });
  await vi.waitFor(() => expect(launch).toHaveBeenCalled(), { interval: 1 });
  const closed = call('human_close_session', { id: 'default' });
  const next = call('human_goto', { url: site.url });
  expect((await early).text).toContain('was closed before this call finished');
  expect((await closed).isError).toBe(false);
  expect(await next).toMatchObject({ text: `navigated to ${site.url}`, isError: false });
  expect((await call('human_page_text')).text).toContain('home');
});

describe('a browser the user started', () => {
  let users: Browser;
  let cdpUrl: string;

  beforeEach(async () => {
    const port = await freePort();
    cdpUrl = `http://127.0.0.1:${port}`;
    users = await chromium.launch({ args: [`--remote-debugging-port=${port}`] });
    await (await users.newPage()).goto(site.url);
  });
  afterEach(() => users.close());

  it('is left running, with its tab, however we let go of it', async () => {
    server = await connect({ browser: { mode: 'cdp', cdpUrl } });
    const { call, sessions } = server;
    const letGo = [
      () => call('human_close_session', { id: 'default' }),
      () => call('human_restart_browser'),
      () => sessions.shutdown(),
    ];
    for (const close of letGo) {
      await call('human_goto', { url: `${site.url}/login` });
      const { value: page } = await sessions.run(undefined, async (session) => session.page);
      // Playwright's emitters are Node's, though its types do not say so.
      const listeners = () => (page as unknown as EventEmitter).listenerCount('console');
      const attached = listeners();
      await close();
      expect(page.isClosed()).toBe(false);
      expect(listeners()).toBe(attached - 1);
      expect(users.isConnected()).toBe(true);
    }
  });
});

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
