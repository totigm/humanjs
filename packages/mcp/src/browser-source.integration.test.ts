import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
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

/** Long enough for the next call to count as sent after seeing the ones before. */
const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 1100));
