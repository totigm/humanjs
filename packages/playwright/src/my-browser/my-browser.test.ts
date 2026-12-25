import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MyBrowserName } from './browsers';
import type { FoundBrowser } from './find';
import { connectToMyBrowser, type MyBrowserOptions } from './index';

// Nothing here looks for a browser or connects to one: both are stand-ins. What
// a real browser does is in the integration tests.

const { connectOverCDP, findOpenBrowsers, playwright, sockets } = vi.hoisted(() => ({
  connectOverCDP: vi.fn(),
  findOpenBrowsers: vi.fn(),
  playwright: { version: '1.61.0' },
  sockets: [] as FakeSocket[],
}));
vi.mock('playwright', () => ({ chromium: { connectOverCDP } }));
vi.mock('ws', () => ({ WebSocket: FakeSocket }));
// Only used to read the version of Playwright.
vi.mock('node:module', async (original) => ({
  ...(await original<typeof import('node:module')>()),
  createRequire: () => () => playwright,
}));
vi.mock('./find', async (original) => ({
  ...(await original<typeof import('./find')>()),
  findOpenBrowsers,
}));

/** A socket that waits for the person until a test says what they did. */
class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 0;

  constructor(readonly address: string) {
    super();
    if (!address.startsWith('ws')) throw new SyntaxError(`Invalid URL: ${address}`);
    sockets.push(this);
  }

  allow() {
    this.readyState = 1;
    this.emit('open');
  }

  /** What the socket says when the browser refuses, and also when it quits. */
  drop() {
    this.emit('error', new Error(`socket hang up at ${this.address}`));
    this.close();
  }

  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }

  terminate() {
    this.close();
  }
}

const ADDRESS = 'ws://127.0.0.1:9222/devtools/browser/secret-id';
const chrome: FoundBrowser = {
  id: 'chrome',
  name: 'Google Chrome',
  majorVersion: 159,
  endpoint: null,
};
const dia: FoundBrowser = { id: 'dia', name: 'Dia', majorVersion: 159, endpoint: null };
const accepting = (browser: FoundBrowser): FoundBrowser => ({ ...browser, endpoint: ADDRESS });

const CHECKBOX_LINE =
  'Dia is open, but it is not accepting connections yet.\nIn Dia, open  chrome://inspect/#remote-debugging  and tick the checkbox.';
const PERMISSION_LINE = 'Dia is asking for permission: choose Allow.';

/** As much of a connected browser as connecting touches. */
const connection = (version = '159.0.8154.6') => ({
  version: () => version,
  contexts: () => [Object.assign(new EventEmitter(), { pages: () => [], addInitScript: vi.fn() })],
});

/** The socket to the browser, once there is one. */
async function socket(): Promise<FakeSocket> {
  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  return sockets[0] as FakeSocket;
}

let lines: string[];

/** Starts connecting. What comes of it is asked for later, once time has passed. */
function start(options: MyBrowserOptions = {}): Promise<unknown> {
  const connecting = connectToMyBrowser({ onWaiting: (line) => lines.push(line), ...options });
  connecting.catch(() => undefined);
  return connecting;
}

const failure = (connecting: Promise<unknown>): Promise<Error> =>
  connecting.then(
    () => Promise.reject(new Error('It connected.')),
    (error) => error as Error,
  );

beforeEach(() => {
  vi.useFakeTimers();
  lines = [];
  sockets.length = 0;
  playwright.version = '1.61.0';
  connectOverCDP.mockReset().mockImplementation(async () => connection());
  findOpenBrowsers.mockReset().mockResolvedValue([accepting(dia)]);
});

afterEach(() => {
  // Whatever came of it, nothing goes on waiting: that would keep the process.
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('waiting for the checkbox', () => {
  it('says what to do once, and connects as soon as it is done', async () => {
    findOpenBrowsers.mockResolvedValue([dia]);
    const connecting = start();
    await vi.waitFor(() => expect(lines).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(5000);
    expect(sockets).toEqual([]);

    findOpenBrowsers.mockResolvedValue([accepting(dia)]);
    await vi.advanceTimersByTimeAsync(500);
    (await socket()).allow();

    expect(await connecting).toMatchObject({ name: 'Dia' });
    expect(lines).toEqual([CHECKBOX_LINE]);
  });

  it('gives up when it never comes', async () => {
    findOpenBrowsers.mockResolvedValue([dia]);
    const connecting = start({ timeoutMs: 3000 });
    await vi.waitFor(() => expect(lines).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(3000);

    await expect(connecting).rejects.toThrow(
      'Dia did not start accepting connections. If the checkbox is greyed out, whoever manages this computer has switched it off.',
    );
    expect(sockets).toEqual([]);
  });

  it('goes on for the browser it began with, whatever another one does', async () => {
    findOpenBrowsers.mockResolvedValue([dia]);
    const connecting = start();
    await vi.waitFor(() => expect(lines).toHaveLength(1));

    findOpenBrowsers.mockResolvedValue([accepting(chrome), dia]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sockets).toEqual([]);

    findOpenBrowsers.mockResolvedValue([accepting(chrome), accepting(dia)]);
    await vi.advanceTimersByTimeAsync(500);
    (await socket()).allow();
    expect(await connecting).toMatchObject({ name: 'Dia' });
  });

  it('stops when the browser is closed', async () => {
    findOpenBrowsers.mockResolvedValue([dia]);
    const connecting = start();
    await vi.waitFor(() => expect(lines).toHaveLength(1));

    findOpenBrowsers.mockResolvedValue([]);
    await vi.advanceTimersByTimeAsync(500);

    await expect(connecting).rejects.toThrow('Dia was closed. Open it and try again.');
  });

  it('does not wait when there is nothing to wait for', async () => {
    findOpenBrowsers.mockResolvedValue([]);
    await expect(start()).rejects.toThrow('No browser that HumanJS can use is open.');

    findOpenBrowsers.mockResolvedValue([chrome, dia]);
    await expect(start()).rejects.toThrow('Say which one to use: chrome or dia.');

    findOpenBrowsers.mockResolvedValue([{ ...dia, majorVersion: 143 }]);
    await expect(start({ browser: 'dia' })).rejects.toThrow('Dia is version 143.');
    expect(lines).toEqual([]);
  });

  it('takes a name from code without types as a person may write it', async () => {
    findOpenBrowsers.mockResolvedValue([accepting(chrome), accepting(dia)]);
    const connecting = start({ browser: 'Dia' as MyBrowserName });
    (await socket()).allow();
    expect(await connecting).toMatchObject({ name: 'Dia' });

    findOpenBrowsers.mockClear();
    for (const [browser, reason] of [
      ['firefox', 'Firefox does not offer this connection. Use one of: chrome,'],
      ['netscape', '"netscape" is not a browser HumanJS knows. Use one of: chrome,'],
    ] as const) {
      await expect(start({ browser: browser as MyBrowserName })).rejects.toThrow(reason);
    }
    expect(findOpenBrowsers).not.toHaveBeenCalled();
  });

  it('speaks on stderr when nobody listens', async () => {
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    findOpenBrowsers.mockResolvedValue([dia]);
    const connecting = start({ onWaiting: undefined, timeoutMs: 1000 });
    await vi.waitFor(() => expect(stderr).toHaveBeenCalledWith(CHECKBOX_LINE));
    await vi.advanceTimersByTimeAsync(1000);
    await failure(connecting);
  });
});

describe('asking for permission', () => {
  it('connects Playwright once it is given, and leaves downloads as they are', async () => {
    const connecting = start({ timeoutMs: 7000 });
    const { address } = await socket();
    expect(address).toBe(ADDRESS);
    expect(connectOverCDP).not.toHaveBeenCalled();

    (await socket()).allow();
    await connecting;
    const [transport, options] = connectOverCDP.mock.calls[0] ?? [];
    expect(transport).toMatchObject({ isOpen: true });
    expect(options).toEqual({ noDefaults: true, timeout: 7000 });
  });

  it('says so when it takes more than a moment', async () => {
    const connecting = start();
    await socket();
    await vi.advanceTimersByTimeAsync(1000);
    expect(lines).toEqual([PERMISSION_LINE]);

    await vi.advanceTimersByTimeAsync(60_000);
    (await socket()).allow();
    await connecting;
    expect(lines).toEqual([PERMISSION_LINE]);
  });

  it('says nothing when it connects at once', async () => {
    const connecting = start();
    (await socket()).allow();
    await connecting;
    await vi.advanceTimersByTimeAsync(5000);
    expect(lines).toEqual([]);
  });

  it('waits for it as long as it was told, or else two minutes', async () => {
    for (const [options, milliseconds] of [
      [{ timeoutMs: 7000 }, 7000],
      [{}, 120_000],
    ] as const) {
      sockets.length = 0;
      const connecting = start(options);
      const waiting = await socket();
      await vi.advanceTimersByTimeAsync(milliseconds - 100);
      expect(waiting.readyState).toBe(0);

      await vi.advanceTimersByTimeAsync(100);
      await expect(connecting).rejects.toThrow('Dia did not let HumanJS connect.');
      expect(waiting.readyState).toBe(3);
    }
  });

  it('asks to try again when it is refused, without repeating the address', async () => {
    const connecting = start();
    (await socket()).drop();
    const error = await failure(connecting);

    expect(error.message).toContain('Dia did not let HumanJS connect. Try again and choose Allow.');
    expect(`${error.stack}${error.cause}`).not.toContain('secret-id');
    // It is not asking for anything any more.
    await vi.advanceTimersByTimeAsync(5000);
    expect(lines).toEqual([]);
  });

  it('does not talk about permission when the browser was closed meanwhile', async () => {
    const connecting = start();
    const waiting = await socket();
    // It drops the connection first, and lets go of its profile a moment later.
    findOpenBrowsers.mockResolvedValueOnce([dia]).mockResolvedValue([]);
    waiting.drop();
    await vi.advanceTimersByTimeAsync(500);

    await expect(connecting).rejects.toThrow('Dia was closed. Open it and try again.');
  });

  it('fails when whoever is told what to do fails', async () => {
    const onWaiting = () => {
      throw new Error('nobody is there');
    };
    const connecting = start({ onWaiting });
    const waiting = await socket();
    await vi.advanceTimersByTimeAsync(1000);
    await expect(connecting).rejects.toThrow('nobody is there');
    expect(waiting.readyState).toBe(3);

    findOpenBrowsers.mockResolvedValue([dia]);
    await expect(start({ onWaiting })).rejects.toThrow('nobody is there');
  });

  it('lets go of the connection when Playwright cannot use it', async () => {
    connectOverCDP.mockRejectedValue(new Error('made up'));
    const connecting = start();
    (await socket()).allow();

    await expect(connecting).rejects.toThrow('HumanJS lost the connection to Dia. Try again.');
    expect((await socket()).readyState).toBe(3);
  });
});

describe('a browser started by hand', () => {
  const cdpUrl = 'http://localhost:9222/?token=secret';
  const webSocketDebuggerUrl = 'ws://localhost:9222/devtools/browser/secret-id';
  let fetched: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetched = vi.fn(async () => Response.json({ webSocketDebuggerUrl }));
    vi.stubGlobal('fetch', fetched);
  });

  it('is asked where to connect to, without looking for one', async () => {
    const connecting = start({ cdpUrl });
    (await socket()).allow();
    expect(await connecting).toMatchObject({ name: 'the browser' });
    expect(String(fetched.mock.calls[0]?.[0])).toBe(
      'http://localhost:9222/json/version/?token=secret',
    );
    expect(sockets[0]?.address).toBe(webSocketDebuggerUrl);
    expect(findOpenBrowsers).not.toHaveBeenCalled();
  });

  it('is connected to directly when the address is already that of a socket', async () => {
    const connecting = start({ cdpUrl: 'wss://example.com/browser?token=secret' });
    (await socket()).allow();
    await connecting;
    expect(sockets[0]?.address).toBe('wss://example.com/browser?token=secret');
    expect(fetched).not.toHaveBeenCalled();
  });

  it('goes by the name it gives itself', async () => {
    connectOverCDP.mockResolvedValue(connection('Vivaldi/8.1.4087.50'));
    const connecting = start({ cdpUrl });
    (await socket()).allow();
    expect(await connecting).toMatchObject({ name: 'Vivaldi' });
  });

  it('is named by its host only when it cannot be reached', async () => {
    const unreachable = async () => {
      throw new Error(`fetch failed: ${cdpUrl}`);
    };
    const notABrowser = async () => new Response('Not found', { status: 404 });
    const somethingElse = async () => Response.json({ version: 1 });
    for (const answer of [unreachable, notABrowser, somethingElse]) {
      fetched.mockImplementation(answer);
      const error = await failure(start({ cdpUrl }));
      expect(error.message).toContain('could not connect to a browser at localhost:9222.');
      expect(`${error.stack}${error.cause}`).not.toMatch(/token|secret/);
    }
    expect(sockets).toEqual([]);
  });

  it('says whether it refused or is gone when it drops the connection', async () => {
    const refused = start({ cdpUrl });
    (await socket()).drop();
    const error = await failure(refused);
    expect(error.message).toContain('The browser at localhost:9222 did not let HumanJS connect.');
    expect(`${error.stack}${error.cause}`).not.toMatch(/token|secret/);

    sockets.length = 0;
    const gone = start({ cdpUrl });
    const waiting = await socket();
    fetched.mockRejectedValue(new Error('fetch failed'));
    waiting.drop();
    expect((await failure(gone)).message).toContain(
      'Check the address, and that the browser is open',
    );
  });

  it('needs an address, and does not repeat what is not one', async () => {
    for (const wrong of ['localhost:9222?token', 'token']) {
      const error = await failure(start({ cdpUrl: wrong }));
      expect(error.message).toContain('http://localhost:9222');
      expect(error.message).not.toContain('token');
    }
    expect(fetched).not.toHaveBeenCalled();
  });

  it('may ask for permission too', async () => {
    const connecting = start({ cdpUrl });
    const waiting = await socket();
    await vi.advanceTimersByTimeAsync(1000);
    expect(lines).toEqual([
      'The browser at localhost:9222 has not answered yet. If it is asking for permission, choose Allow.',
    ]);
    waiting.allow();
    await connecting;
  });
});

describe('an older Playwright', () => {
  it.each([
    ['1.59.0', {}],
    ['1.60.2', { cdpUrl: 'http://localhost:9222' }],
  ])('is refused (%s)', async (version, options) => {
    playwright.version = version;
    await expect(start(options)).rejects.toThrow(
      `Using your own browser needs Playwright 1.61 or later; this project has ${version}.`,
    );
    expect(findOpenBrowsers).not.toHaveBeenCalled();
    expect(sockets).toEqual([]);
  });

  it.each(['1.61.0-alpha-2026-05-01', '1.65.2', '2.0.0'])('is not %s', async (version) => {
    playwright.version = version;
    const connecting = start();
    (await socket()).allow();
    await expect(connecting).resolves.toBeDefined();
  });
});
