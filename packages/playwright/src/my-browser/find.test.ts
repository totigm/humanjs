import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { type AddressInfo, createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Machine, parseMyBrowserName } from './browsers';
import { chooseBrowser, type FoundBrowser, findOpenBrowsers } from './find';

// Every machine here has a made-up home folder and an empty environment, so that
// nothing can reach the browsers of whoever runs the tests.

let home: string;
let gonePid: number;
let servers: Server[] = [];

beforeAll(async () => {
  const child = spawn(process.execPath, ['-e', '']);
  await once(child, 'exit');
  gonePid = child.pid as number; // A spawned process that exited has had a pid.
});

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'humanjs-my-browser-test-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.map((server) => new Promise((done) => server.close(done))));
  servers = [];
  await rm(home, { recursive: true, force: true });
});

function machine(platform: NodeJS.Platform, env: NodeJS.ProcessEnv = {}): Machine {
  return { platform, home, env };
}

const mac = () => machine('darwin');
const macFolder = (...parts: string[]) => join(home, 'Library', 'Application Support', ...parts);
const chromeFolder = () => macFolder('Google', 'Chrome');

/** A profile folder that the browser running as `pid` holds. */
async function openProfile(folder: string, pid: number = process.pid): Promise<void> {
  await mkdir(folder, { recursive: true });
  await symlink(`some-host.local-${pid}`, join(folder, 'SingletonLock'));
}

async function listen(): Promise<{ port: number; server: Server }> {
  const server = createServer((socket) => socket.destroy());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  servers.push(server);
  return { port: (server.address() as AddressInfo).port, server };
}

async function onlyFound(): Promise<FoundBrowser> {
  const found = await findOpenBrowsers(mac());
  expect(found).toHaveLength(1);
  return found[0] as FoundBrowser;
}

describe('findOpenBrowsers', () => {
  it('finds a browser in the macOS profile folder', async () => {
    await openProfile(chromeFolder());

    expect(await findOpenBrowsers(mac())).toEqual([
      { id: 'chrome', name: 'Google Chrome', majorVersion: null, endpoint: null },
    ]);
  });

  it('finds a browser in the Windows profile folder, by its lock file', async () => {
    const local = join(home, 'local');
    const folder = join(local, 'Google', 'Chrome', 'User Data');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'lockfile'), '');

    const found = await findOpenBrowsers(machine('win32', { LOCALAPPDATA: local }));

    expect(found.map((b) => b.id)).toEqual(['chrome']);
  });

  it('looks for Opera in the roaming folder on Windows', async () => {
    const folder = join(home, 'roaming', 'Opera Software', 'Opera Stable');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'lockfile'), '');

    const found = await findOpenBrowsers(machine('win32', { APPDATA: join(home, 'roaming') }));

    expect(found.map((b) => b.id)).toEqual(['opera']);
  });

  it('uses the usual Windows folders when the variables are missing', async () => {
    const folder = join(home, 'AppData', 'Local', 'Microsoft', 'Edge', 'User Data');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'lockfile'), '');

    const found = await findOpenBrowsers(machine('win32'));

    expect(found.map((b) => b.id)).toEqual(['edge']);
  });

  it('finds a browser in the Linux profile folder', async () => {
    await openProfile(join(home, '.config', 'google-chrome'));

    const found = await findOpenBrowsers(machine('linux'));

    expect(found.map((b) => b.id)).toEqual(['chrome']);
  });

  it('follows XDG_CONFIG_HOME on Linux', async () => {
    await openProfile(join(home, 'config', 'chromium'));

    const found = await findOpenBrowsers(
      machine('linux', { XDG_CONFIG_HOME: join(home, 'config') }),
    );

    expect(found.map((b) => b.id)).toEqual(['chromium']);
  });

  it('lists several open browsers in a fixed order', async () => {
    await openProfile(macFolder('Dia', 'User Data'));
    await openProfile(chromeFolder());

    const found = await findOpenBrowsers(mac());

    expect(found.map((b) => b.name)).toEqual(['Google Chrome', 'Dia']);
  });

  it('offers nothing on a system it has no folders for', async () => {
    await openProfile(join(home, '.config', 'chromium'));

    expect(await findOpenBrowsers(machine('freebsd'))).toEqual([]);
  });

  it('counts a browser whose process belongs to someone else', async () => {
    await openProfile(chromeFolder());
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
    });

    expect((await findOpenBrowsers(mac())).map((b) => b.id)).toEqual(['chrome']);
  });

  it('ignores a lock left by a process that is gone', async () => {
    await openProfile(chromeFolder(), gonePid);

    expect(await findOpenBrowsers(mac())).toEqual([]);
  });

  it('ignores a profile folder with no lock', async () => {
    await mkdir(chromeFolder(), { recursive: true });

    expect(await findOpenBrowsers(mac())).toEqual([]);
    expect(await findOpenBrowsers(machine('win32'))).toEqual([]);
  });

  it('gives the address of a browser whose port answers', async () => {
    const { port } = await listen();
    await openProfile(chromeFolder());
    await writeFile(
      join(chromeFolder(), 'DevToolsActivePort'),
      `${port}\n/devtools/browser/abc-123`,
    );

    const found = await onlyFound();

    expect(found.endpoint).toBe(`ws://127.0.0.1:${port}/devtools/browser/abc-123`);
  });

  it('gives no address when nothing listens on the port left behind', async () => {
    const { port, server } = await listen();
    servers = [];
    await new Promise((done) => server.close(done));
    await openProfile(chromeFolder());
    await writeFile(join(chromeFolder(), 'DevToolsActivePort'), `${port}\n/devtools/browser/abc`);

    expect((await onlyFound()).endpoint).toBeNull();
  });

  it.each([
    ['empty', ''],
    ['only a port', '9333'],
    ['a half written path', '9333\n/devtools/brow'],
    ['a port that is not a number', 'nine\n/devtools/browser/abc'],
    ['a port out of range', '70000\n/devtools/browser/abc'],
    ['port zero', '0\n/devtools/browser/abc'],
  ])('gives no address for a port file that is %s', async (_, content) => {
    await openProfile(chromeFolder());
    await writeFile(join(chromeFolder(), 'DevToolsActivePort'), content);

    expect((await onlyFound()).endpoint).toBeNull();
  });

  it('reads the major version', async () => {
    await openProfile(chromeFolder());
    await writeFile(join(chromeFolder(), 'Last Version'), '159.0.8154.113');

    expect((await onlyFound()).majorVersion).toBe(159);
  });

  it.each([
    ['Vivaldi', () => macFolder('Vivaldi')],
    ['Opera', () => macFolder('com.operasoftware.Opera')],
  ])('leaves the version of %s unknown, which has numbers of its own', async (_, folder) => {
    await openProfile(folder());
    await writeFile(join(folder(), 'Last Version'), '7.6.3797.63');

    const found = await onlyFound();

    expect(found.majorVersion).toBeNull();
    expect(chooseBrowser([found])).toBe(found);
  });

  it('leaves the version unknown when the file does not say', async () => {
    await openProfile(chromeFolder());
    await writeFile(join(chromeFolder(), 'Last Version'), '');

    expect((await onlyFound()).majorVersion).toBeNull();
  });
});

describe('chooseBrowser', () => {
  const chrome: FoundBrowser = {
    id: 'chrome',
    name: 'Google Chrome',
    majorVersion: 159,
    endpoint: null,
  };
  const dia: FoundBrowser = { id: 'dia', name: 'Dia', majorVersion: 159, endpoint: null };
  const edge: FoundBrowser = {
    id: 'edge',
    name: 'Microsoft Edge',
    majorVersion: 159,
    endpoint: null,
  };
  const accepting = (browser: FoundBrowser): FoundBrowser => ({
    ...browser,
    endpoint: 'ws://127.0.0.1:9333/devtools/browser/abc',
  });

  it('takes the one that accepts connections', () => {
    expect(chooseBrowser([chrome, accepting(dia)]).id).toBe('dia');
  });

  it('takes the only one open', () => {
    expect(chooseBrowser([chrome]).id).toBe('chrome');
  });

  it('takes the one asked for', () => {
    expect(chooseBrowser([chrome, accepting(dia)], 'chrome').id).toBe('chrome');
  });

  it('asks which one when several are open', () => {
    expect(() => chooseBrowser([chrome, dia])).toThrow(
      'Google Chrome and Dia are open. Say which one to use: chrome or dia.',
    );
    expect(() => chooseBrowser([dia, chrome, edge])).toThrow(
      'Google Chrome, Microsoft Edge and Dia are open. Say which one to use: chrome, edge or dia.',
    );
  });

  it('asks only about the ones that accept connections when there are several', () => {
    expect(() => chooseBrowser([chrome, accepting(edge), accepting(dia)])).toThrow(
      'Microsoft Edge and Dia are open. Say which one to use: edge or dia.',
    );
  });

  it('says so when none is open', () => {
    expect(() => chooseBrowser([])).toThrow('No browser that HumanJS can use is open.');
  });

  it('says so when the one asked for is not open', () => {
    expect(() => chooseBrowser([chrome], 'dia')).toThrow('Dia is not open. Open it and try again.');
  });

  it('refuses a version that is too old, named or not', () => {
    const old = { ...chrome, majorVersion: 143 };
    const message =
      'Google Chrome is version 143. This needs 144 or later: update it and try again.';

    expect(() => chooseBrowser([old])).toThrow(message);
    expect(() => chooseBrowser([old], 'chrome')).toThrow(message);
  });

  it('takes one that accepts connections, whatever its version', () => {
    const old = accepting({ ...chrome, majorVersion: 143 });
    expect(chooseBrowser([old, dia])).toBe(old);
    expect(chooseBrowser([old, dia], 'chrome')).toBe(old);
  });

  it('accepts the oldest version that works, and one it cannot read', () => {
    expect(chooseBrowser([{ ...chrome, majorVersion: 144 }]).id).toBe('chrome');
    expect(chooseBrowser([{ ...chrome, majorVersion: null }]).id).toBe('chrome');
  });
});

describe('parseMyBrowserName', () => {
  const all =
    'chrome, chrome-beta, chrome-dev, chrome-canary, edge, brave, arc, dia, vivaldi, opera, chromium';

  it('ignores letter case and surrounding spaces', () => {
    expect(parseMyBrowserName(' Chrome-Canary ')).toBe('chrome-canary');
  });

  it.each([
    ['firefox', 'Firefox'],
    ['Safari', 'Safari'],
  ])('explains that %s cannot be used', (value, name) => {
    expect(() => parseMyBrowserName(value)).toThrow(
      `${name} does not offer this connection. Use one of: ${all}.`,
    );
  });

  it('lists the names it knows', () => {
    expect(() => parseMyBrowserName('chrom')).toThrow(
      `"chrom" is not a browser HumanJS knows. Use one of: ${all}.`,
    );
  });

  it('does not take a property of every object for a browser', () => {
    expect(() => parseMyBrowserName('constructor')).toThrow('is not a browser HumanJS knows');
  });
});
