import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { connect as connectTo, createServer, type Server, type Socket } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Timeline } from '@humanjs/playwright';
import { openPersonsBrowser, type PersonsBrowser, type PersonsTab } from '@humanjs/testing';
import { chromium } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpEnv, MyBrowserConfig } from './env';
import { connect, serve, type TestServer, type TestSite } from './testing';

/**
 * Working in the browser that somebody already has open, and what they notice
 * of it. "The person" is a Chromium with a temporary home folder.
 */

/** How much longer than it needs a recording takes to be written, in milliseconds. */
const slowWriting = vi.hoisted(() => ({ ms: 0 }));
vi.mock('./recording-export', async (original) => {
  const real = await original<typeof import('./recording-export')>();
  const exportRecording: typeof real.exportRecording = async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, slowWriting.ms));
    return real.exportRecording(...args);
  };
  return { ...real, exportRecording };
});

const DO_NOT_CALL =
  'Only the user can do this, so tell them, and do not call again until they say so.';

const KEEPS_ITS_SIZE = 'This is a window of your own browser, so it keeps its size.';

let site: TestSite;
let person: PersonsBrowser;
let theirs: PersonsTab;
let server: TestServer | undefined;
/** The person's tabs, when there are none of ours. */
let before: { readonly id: string; readonly url: string }[];

/**
 * The home folder that this process has from now on. `mine` looks for browsers
 * there, and must never look in the one of whoever runs the tests. That is why
 * the real one never comes back, not even at the end.
 */
function moveTo(home: string): void {
  process.env.HOME = home;
  process.env.XDG_CONFIG_HOME = join(home, '.config');
  if (homedir() !== home) throw new Error('This process still has the real home folder.');
}

const tabsOf = async (browser: PersonsBrowser) =>
  (await browser.tabs()).sort((a, b) => a.id.localeCompare(b.id));

beforeAll(async () => {
  person = await openPersonsBrowser(chromium.executablePath());
  Object.assign(process.env, person.env);
  moveTo(person.home);
  site = await serve({
    '/ours': `<title>Ours</title><textarea id="text"></textarea>
      <button id="b" onclick="console.log('said by ours'); fetch('/asked-by-ours')">Go</button>`,
    '/theirs': `<title>Theirs</title><script>
      setInterval(() => { console.log('said by theirs'); fetch('/asked-by-theirs') }, 50)
    </script>`,
  });
  theirs = await person.openTab(`${site.url}/theirs`);
});
afterAll(async () => {
  await person?.quit();
  await site?.close();
});

beforeEach(async () => {
  moveTo(person.home);
  before = await tabsOf(person);
});
async function stopServer() {
  await server?.close();
  server = undefined;
}
afterEach(async () => {
  await stopServer();
  // Whatever a test did, they have their tabs, and nothing else.
  expect(await tabsOf(person)).toEqual(before);
  expect(await cursorsInTheirs()).toBe(0);
});

const cursorsInTheirs = () =>
  theirs.evaluate('document.querySelectorAll("[data-humanjs-cursor]").length');

async function start(browser: MyBrowserConfig, env: Partial<McpEnv> = {}): Promise<TestServer> {
  server = await connect({ browser, viewport: null, speed: 'fast', ...env });
  return server;
}
const byAddress = () => ({ mode: 'cdp', cdpUrl: person.cdpUrl }) as const;

/** The page behind the default session, to look at it as the person can. */
async function ourPage() {
  const { value } = await (server as TestServer).sessions.run(undefined, async ({ page }) => page);
  return value;
}

/** Waits until `check` stops throwing. A busy machine needs more than the usual second. */
const eventually = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 10_000 });

/** Long enough for the next call to count as sent after seeing the ones before. */
const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 1100));

/** Every way the server lets go of its window. */
const LEAVING: [string, (server: TestServer) => Promise<unknown>][] = [
  ['closing the session', ({ call }) => call('human_close_session', { id: 'default' })],
  ['a restart', ({ call }) => call('human_restart_browser')],
  ['the end of the server', ({ sessions }) => sessions.shutdown()],
];

describe.each([
  ['found by itself', (): MyBrowserConfig => ({ mode: 'mine' })],
  ['found by name', (): MyBrowserConfig => ({ mode: 'mine', browser: 'chromium' })],
  ['at an address', (): MyBrowserConfig => byAddress()],
])('a browser that is open, %s', (_, browser) => {
  it('gets a window of ours, and nothing of theirs reaches the agent', async () => {
    const { call } = await start(browser());
    expect((await call('human_goto', { url: `${site.url}/ours` })).text).toBe(
      `navigated to ${site.url}/ours`,
    );
    await call('human_click', { selector: '#b' });
    await eventually(async () =>
      expect((await call('human_network_requests')).text).toContain('/asked-by-ours'),
    );
    for (const tool of ['human_console_messages', 'human_network_requests']) {
      const { text } = await call(tool);
      expect(text).toMatch(/by.ours/);
      expect(text).not.toMatch(/by.theirs/);
    }
    const page = await ourPage();
    expect(page.context().pages()).toEqual([page]);
    expect(await page.locator('[data-humanjs-cursor]').count()).toBe(1);
    expect(await cursorsInTheirs()).toBe(0);
    expect(await tabsOf(person)).toHaveLength(before.length + 1);
  });

  it('keeps the size of the window, and says so', async () => {
    const { call } = await start(browser());
    const size = async () => (await ourPage()).evaluate(() => [innerWidth, innerHeight]);
    const own = await size();
    const answer = await call('human_set_viewport', { width: 500, height: 400 });
    expect(answer).toMatchObject({ text: KEEPS_ITS_SIZE, isError: false });
    expect(await size()).toEqual(own);

    await call('human_close_session', { id: 'default' });
    const asked = { id: 'default', width: 500, height: 400 };
    const created = await call('human_create_session', asked);
    expect(created.text).toMatch(/^created session "default" .*\nnote: /);
    expect(created.text).toContain(KEEPS_ITS_SIZE);
    expect(await size()).toEqual(own);
  });

  it('has one window, so there is one session', async () => {
    const { call } = await start(browser());
    const refused = await call('human_create_session', { id: 'second' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("In the user's own browser HumanJS works in a single window");
  });
});

describe('human_browser_info', () => {
  it('tells whose browser it is, before and after connecting', async () => {
    const { call } = await start({ mode: 'mine' });
    const { text: first } = await call('human_browser_info');
    expect(first).toContain('Mode: a window in your own browser, with your logins.');
    expect(first).toContain('Connected: no.');
    await call('human_goto', { url: `${site.url}/ours` });
    const { text } = await call('human_browser_info');
    expect(text).toContain('Mode: a window in your own browser (Chromium), with your logins.');
    expect(text).toContain('Connected: yes.');
    // Of a browser that we launch.
    expect(text).not.toMatch(/Channel|running/);
  });

  it('names the address of one that was started by hand', async () => {
    const { call } = await start(byAddress());
    await call('human_goto', { url: `${site.url}/ours` });
    const { text } = await call('human_browser_info');
    expect(text).toContain(`Mode: a window in the browser you started (${person.cdpUrl})`);
    expect(text).toContain('Connected: yes.');
  });
});

it('says that HUMANJS_VIEWPORT does not apply', async () => {
  const { call } = await start(byAddress(), { viewport: { width: 500, height: 400 } });
  // Opens nothing just to say it.
  const { text: answer } = await call('human_set_viewport', { width: 300, height: 200 });
  expect(answer).toBe(KEEPS_ITS_SIZE);
  expect((await call('human_browser_info')).text).toContain('Connected: no.');
  const { text } = await call('human_goto', { url: `${site.url}/ours` });
  expect(text).toContain(`note: ${KEEPS_ITS_SIZE} HUMANJS_VIEWPORT does not apply to it.`);
  expect((await call('human_page_info')).text).not.toContain('note:');
});

describe('leaving', () => {
  it.each(LEAVING)('by %s cuts off what was running, and leaves no window', async (_, leave) => {
    const { call } = await start(byAddress(), { speed: 'human', actionTimeoutMs: 0 });
    await call('human_goto', { url: `${site.url}/ours` });
    const page = await ourPage();
    // What was opened from our window is ours as well.
    await page.evaluate(() => void open('/ours'));
    await eventually(async () => expect(await tabsOf(person)).toHaveLength(before.length + 2));

    const value = 'a sentence long enough to be in the middle of it for quite a while';
    const typing = call('human_type', { selector: '#text', value });
    await eventually(async () =>
      expect((await page.locator('#text').inputValue()).length).toBeGreaterThan(3),
    );
    await nextTurn();
    await leave(server as TestServer);
    expect((await typing).text).toContain('was closed before this call finished');
    expect(await tabsOf(person)).toEqual(before);
  });

  it('gives back what was recorded in it until then', async () => {
    const { call, outputDir } = await start(byAddress(), { actionTimeoutMs: 0 });
    await call('human_goto', { url: `${site.url}/ours` });
    await call('human_start_recording', { name: 'mine', quality: 'fast' });
    await call('human_click', { selector: '#b' });
    const closed = await call('human_close_session', { id: 'default' });
    const files = (await readdir(outputDir)).sort();
    expect(files.map((name) => name.replace(/-\d+/, '-N'))).toEqual(['mine-N.json', 'mine-N.mp4']);
    for (const name of files) expect(closed.text).toContain(name);
    const { events } = JSON.parse(
      await readFile(join(outputDir, files[0] as string), 'utf8'),
    ) as Timeline;
    expect(events[0]?.type).toBe('click');
  });

  it('for a saved profile works at any time, and never the other way round', async () => {
    const { call } = await start(byAddress());
    await call('human_goto', { url: `${site.url}/ours` });
    const switched = await call('human_enable_persistence', { profile: 'work', restartNow: true });
    expect(switched.text).toContain('Disconnected from your browser, which stays open.');
    expect(switched.text).toContain('The next action launches a fresh browser');
    // It comes first, so with it the other setting would do nothing.
    expect(switched.text).toMatch(/set HUMANJS_USER_DATA_DIR=\S+ and remove HUMANJS_CDP_URL in/);
    expect(await tabsOf(person)).toEqual(before);
    await call('human_goto', { url: `${site.url}/ours` });
    expect((await call('human_browser_info')).text).toContain('Mode: persistent profile');
    expect(await tabsOf(person)).toEqual(before);
    await call('human_restart_browser');
    await call('human_goto', { url: `${site.url}/ours` });
    expect(await tabsOf(person)).toEqual(before);
  });
});

describe('a browser that asks for permission', () => {
  let door: Door;
  beforeEach(async () => {
    door = await doorOf(person);
  });
  afterEach(async () => {
    await stopServer(); // Before its connection is cut, to see what it leaves by itself.
    await door.close();
  });
  const askingFirst = (): MyBrowserConfig => ({ mode: 'cdp', cdpUrl: door.url });

  /** Until what they allowed has had the time to do something. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

  it('is asked once, however often the window is closed and opened', async () => {
    const { call } = await start(askingFirst());
    door.answer = 'allow';
    const go = () => call('human_goto', { url: `${site.url}/ours` });
    await go();
    await call('human_close_session', { id: 'default' });
    expect(await tabsOf(person)).toEqual(before);
    await go();

    // The person closes it, while something is going on in it.
    const clicking = call('human_click', { selector: '#never' });
    const ours = (await tabsOf(person)).find(({ id }) => !before.some((tab) => tab.id === id));
    await person.closeTab(ours?.id as string);
    const cut = await clicking;
    expect(cut.isError).toBe(true);
    expect(cut.text).toContain('note: this session ended because its tab was closed.');
    const next = await go();
    expect(next.isError).toBe(false);
    expect(next.text).toContain('note: the browser session was restarted');
    expect(door.requests).toHaveLength(1);
    expect(door.connections()).toBe(1);
  });

  it('is asked again after a restart, which ends the connection before', async () => {
    const { call } = await start(askingFirst());
    door.answer = 'allow';
    await call('human_goto', { url: `${site.url}/ours` });
    const { text } = await call('human_restart_browser');
    expect(text).toMatch(
      /^Disconnected from your browser, which stays open\. The next action .* may ask you for permission/,
    );
    await eventually(() => expect(door.connections()).toBe(0));
    await call('human_goto', { url: `${site.url}/ours` });
    expect(door.requests).toHaveLength(2);
    expect(door.connections()).toBe(1);
  });

  it('has never two connections of ours, however long it takes to leave', async () => {
    // Its socket at once, because a browser that hangs does not tell the address of it.
    const version = await (await fetch(`${door.url}/json/version`)).json();
    const { webSocketDebuggerUrl } = version as { webSocketDebuggerUrl: string };
    const { call } = await start({ mode: 'cdp', cdpUrl: webSocketDebuggerUrl });
    door.answer = 'allow';
    await call('human_goto', { url: `${site.url}/ours` });
    person.hang();
    try {
      const restarting = call('human_restart_browser');
      await settle();
      const next = call('human_goto', { url: `${site.url}/ours` });
      await settle();
      expect(door.requests).toHaveLength(1);
      expect(door.connections()).toBe(1);
      person.recover();
      expect((await restarting).isError).toBe(false);
      expect((await next).isError).toBe(false);
    } finally {
      person.recover();
    }
    expect(door.requests).toHaveLength(2);
    expect(door.connections()).toBe(1);
  });

  it('keeps the request when the session that waited for it is closed', async () => {
    const running = await start(askingFirst());
    const waiting = running.call('human_goto', { url: `${site.url}/ours` });
    await eventually(() => expect(door.requests).toHaveLength(1));
    await eventually(async () =>
      expect((await running.call('human_browser_info')).text).toMatch(
        /Connected: not yet\.\n.*choose Allow/,
      ),
    );
    await running.call('human_close_session', { id: 'default' });
    expect((await waiting).isError).toBe(true);
    door.requests[0]?.allow();
    await settle();
    expect(await tabsOf(person)).toEqual(before);
    expect(door.connections()).toBe(1);

    const next = await running.call('human_goto', { url: `${site.url}/ours` });
    expect(next).toMatchObject({ isError: false, text: `navigated to ${site.url}/ours` });
    expect(door.requests).toHaveLength(1);
  });

  it.each([
    ['a restart', ({ call }: TestServer) => call('human_restart_browser')],
    ['the end of the server', ({ sessions }: TestServer) => sessions.shutdown()],
    [
      'a switch to a saved profile',
      async ({ call }: TestServer) => {
        await nextTurn();
        await call('human_close_session', { id: 'default' });
        await call('human_enable_persistence', { profile: 'work' });
      },
    ],
  ])('gets nothing from us if they allow it after %s', async (_, leave) => {
    const running = await start(askingFirst());
    const waiting = running.call('human_goto', { url: `${site.url}/ours` });
    await eventually(() => expect(door.requests).toHaveLength(1));
    await leave(running);
    expect((await waiting).isError).toBe(true);
    door.requests[0]?.allow();
    await eventually(() => expect(door.connections()).toBe(1));
    await eventually(() => expect(door.connections()).toBe(0));
    await settle();
    expect(await tabsOf(person)).toEqual(before);
  });

  it('is not asked again for the calls behind the one that was refused', async () => {
    const { call } = await start(askingFirst());
    door.answer = 'refuse';
    const answers = await Promise.all(
      ['one', 'two', 'three'].map((selector) => call('human_click', { selector })),
    );
    for (const { isError, text } of answers) {
      expect(isError).toBe(true);
      expect(text).toContain('did not let HumanJS connect');
      expect(text).toContain(DO_NOT_CALL);
    }
    expect(door.requests).toHaveLength(1);
    door.answer = 'allow';
    expect((await call('human_goto', { url: `${site.url}/ours` })).isError).toBe(false);
  });
});

describe('when only the user can make it work', () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'humanjs-mcp-mine-'));
    moveTo(home);
  });
  afterEach(() => rm(home, { recursive: true, force: true }));

  /** Makes a browser look open in that home folder. There is none to connect to. */
  async function looksOpen(folder: string, version: string) {
    const isMac = process.platform === 'darwin';
    const profile = join(home, isMac ? 'Library/Application Support' : '.config', folder);
    await mkdir(profile, { recursive: true });
    await symlink(`here-${process.pid}`, join(profile, 'SingletonLock'));
    await writeFile(join(profile, 'Last Version'), version);
  }
  const chrome = process.platform === 'darwin' ? 'Google/Chrome' : 'google-chrome';
  const brave = 'BraveSoftware/Brave-Browser';

  /** What the agent reads. */
  async function answer(browser: MyBrowserConfig = { mode: 'mine' }): Promise<string> {
    const { call } = await start(browser);
    const { text, isError } = await call('human_goto', { url: `${site.url}/ours` });
    expect(isError).toBe(true);
    return text;
  }

  it('tells the agent so when the browser is not open', async () => {
    const said = `Google Chrome is not open. Open it and try again.\n${DO_NOT_CALL}`;
    expect(await answer({ mode: 'mine', browser: 'chrome' })).toContain(said);
  });

  it('tells the agent so when the browser is too old', async () => {
    await looksOpen(chrome, '143.0.1.1');
    expect(await answer()).toContain(`144 or later: update it and try again.\n${DO_NOT_CALL}`);
  });

  it('says where to choose when several are open, because no tool can', async () => {
    await looksOpen(chrome, '159.0.1.1');
    await looksOpen(brave, '159.0.1.1');
    expect(await answer()).toContain(
      'Google Chrome and Brave are open. ' +
        `Say which one to use, as HUMANJS_MY_BROWSER in the MCP config: chrome or brave.\n${DO_NOT_CALL}`,
    );
  });
});

it('connects again once a browser that quit is back, and says so', async () => {
  const first = await openPersonsBrowser(chromium.executablePath());
  let second: PersonsBrowser | undefined;
  try {
    moveTo(first.home);
    const { call } = await start({ mode: 'mine', browser: 'chromium' });
    await call('human_goto', { url: `${site.url}/ours` });
    await call('human_set_speed', { speed: 'instant' });
    await first.quit();
    const closed = await call('human_page_info');
    expect(closed.isError).toBe(true);
    expect(closed.text).toContain('Chromium is not open. Open it and try again.');

    second = await openPersonsBrowser(chromium.executablePath());
    moveTo(second.home);
    const { text, isError } = await call('human_goto', { url: `${site.url}/ours` });
    expect(isError).toBe(false);
    expect(text).toContain('restarted because the browser was closed');
    expect((await call('human_list_sessions')).text).toContain('speed: instant');
    await call('human_close_session', { id: 'default' });
    expect(await second.tabs()).toHaveLength(1);
  } finally {
    await stopServer();
    await Promise.all([first.quit(), second?.quit()]);
  }
});

it('comes back from closing and restarting when the browser hangs', async () => {
  const stuck = await openPersonsBrowser(chromium.executablePath());
  try {
    const { call } = await start({ mode: 'cdp', cdpUrl: stuck.cdpUrl });
    await call('human_goto', { url: `${site.url}/ours` });
    stuck.hang();
    const closed = await call('human_close_session', { id: 'default' });
    expect(closed.text).toMatch(/^closed session "default"\nnote: the browser is not responding/);
    expect((await call('human_restart_browser')).isError).toBe(false);
  } finally {
    await stopServer();
    await stuck.quit();
  }
});

it('says that the window may be open also when a recording took long to save', async () => {
  const stuck = await openPersonsBrowser(chromium.executablePath());
  try {
    const { call } = await start({ mode: 'cdp', cdpUrl: stuck.cdpUrl });
    await call('human_goto', { url: `${site.url}/ours` });
    await call('human_start_recording', { video: false });
    slowWriting.ms = 11_000; // Longer than the browser gets to close the window.
    stuck.hang();
    const { text } = await call('human_close_session', { id: 'default' });
    expect(text).toContain('.json');
    expect(text).toContain('its page may still be open');
  } finally {
    slowWriting.ms = 0;
    await stopServer();
    await stuck.quit();
  }
});

it('opens another window when the page crashed', async () => {
  const { call } = await start(byAddress());
  await call('human_goto', { url: `${site.url}/ours` });
  const page = await ourPage();
  const crashed = new Promise((resolve) => page.once('crash', resolve));
  page.goto('chrome://crash').catch(() => undefined);
  await crashed;
  const answer = await call('human_goto', { url: `${site.url}/ours` });
  expect(answer.isError).toBe(false);
  expect(answer.text).toContain('its page crashed');
  expect(await tabsOf(person)).toHaveLength(before.length + 1);
});

interface Door {
  readonly url: string;
  /** Every time the person was asked to let somebody in. */
  readonly requests: { allow(): void; refuse(): void }[];
  /** What they answer right away. Without it, the test answers for them. */
  answer: 'allow' | 'refuse' | null;
  /** How many they let in that are still there. */
  connections(): number;
  close(): Promise<void>;
}

/**
 * The address of a browser where the person is asked before anybody gets in, as
 * they are in one where they ticked the checkbox. The test browser asks nobody.
 */
async function doorOf(browser: PersonsBrowser): Promise<Door> {
  const { hostname, port } = new URL(browser.cdpUrl);
  const requests: Door['requests'] = [];
  const everybody = new Set<Socket>();
  const inside = new Set<Socket>();
  const door: Server = createServer((visitor) => {
    everybody.add(visitor);
    visitor.on('error', () => undefined);
    visitor.on('close', () => {
      everybody.delete(visitor);
      inside.delete(visitor);
    });
    visitor.once('data', (question) => {
      const letIn = () => {
        const room = connectTo({ host: hostname, port: Number(port) });
        room.on('error', () => visitor.destroy());
        visitor.on('close', () => room.destroy());
        room.write(question);
        visitor.pipe(room).pipe(visitor);
      };
      if (!question.toString().startsWith('GET /devtools/browser/')) return letIn();
      const request = {
        allow: () => {
          inside.add(visitor);
          letIn();
        },
        refuse: () => void visitor.destroy(),
      };
      requests.push(request);
      if (result.answer) request[result.answer]();
    });
  });
  await new Promise<void>((resolve) => door.listen(0, '127.0.0.1', resolve));
  const address = door.address() as { port: number };
  const result: Door = {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    answer: null,
    connections: () => inside.size,
    close: () =>
      new Promise((resolve) => {
        for (const visitor of everybody) visitor.destroy();
        door.close(() => resolve());
      }),
  };
  return result;
}
