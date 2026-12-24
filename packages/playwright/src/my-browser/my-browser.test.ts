import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FoundBrowser } from './find';
import { connectToMyBrowser, type MyBrowserOptions } from './index';

// Nothing here looks for a browser or connects to one: both are stand-ins. What
// a real browser does is in the integration tests.

const { connectOverCDP, findOpenBrowsers, playwright } = vi.hoisted(() => ({
  connectOverCDP: vi.fn(),
  findOpenBrowsers: vi.fn(),
  playwright: { version: '1.60.0' },
}));
vi.mock('playwright', () => ({ chromium: { connectOverCDP } }));
// Only used to read the version of Playwright.
vi.mock('node:module', async (original) => ({
  ...(await original<typeof import('node:module')>()),
  createRequire: () => () => playwright,
}));
vi.mock('./find', async (original) => ({
  ...(await original<typeof import('./find')>()),
  findOpenBrowsers,
}));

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
function connection(version = '159.0.8154.6') {
  const session = Object.assign(new EventEmitter(), { send: async () => ({}) });
  return Object.assign(new EventEmitter(), {
    version: () => version,
    contexts: () => [new EventEmitter()],
    newBrowserCDPSession: async () => session,
  });
}

/** What Playwright says when it cannot connect. */
function refusal(address: string, log: string): Error {
  return new Error(
    `browserType.connectOverCDP: ${log}\nCall log:\n  - <ws connecting> ${address}\n`,
  );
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

const called = (mock: typeof connectOverCDP) => vi.waitFor(() => expect(mock).toHaveBeenCalled());

beforeEach(() => {
  vi.useFakeTimers();
  lines = [];
  playwright.version = '1.60.0';
  connectOverCDP.mockReset().mockImplementation(async () => connection());
  findOpenBrowsers.mockReset().mockResolvedValue([accepting(dia)]);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('waiting for the checkbox', () => {
  it('says what to do once, and connects as soon as it is done', async () => {
    findOpenBrowsers.mockResolvedValue([dia]);
    const connecting = start();
    await vi.waitFor(() => expect(lines).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(5000);
    expect(connectOverCDP).not.toHaveBeenCalled();

    findOpenBrowsers.mockResolvedValue([accepting(dia)]);
    await vi.advanceTimersByTimeAsync(500);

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
    expect(connectOverCDP).not.toHaveBeenCalled();
  });

  it('goes on for the browser it began with, whatever another one does', async () => {
    findOpenBrowsers.mockResolvedValue([dia]);
    const connecting = start();
    await vi.waitFor(() => expect(lines).toHaveLength(1));

    findOpenBrowsers.mockResolvedValue([accepting(chrome), dia]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(connectOverCDP).not.toHaveBeenCalled();

    findOpenBrowsers.mockResolvedValue([accepting(chrome), accepting(dia)]);
    await vi.advanceTimersByTimeAsync(500);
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
  it('leaves the pages as they are, and waits as long as it was told', async () => {
    await start({ timeoutMs: 7000 });
    expect(connectOverCDP).toHaveBeenCalledWith(ADDRESS, { noDefaults: true, timeout: 7000 });
  });

  it('waits two minutes unless told otherwise', async () => {
    await start();
    expect(connectOverCDP.mock.calls[0]?.[1]).toMatchObject({ timeout: 120_000 });
  });

  it('says so when it takes more than a moment', async () => {
    let allow = (_: unknown) => {};
    connectOverCDP.mockReturnValue(
      new Promise((resolve) => {
        allow = resolve;
      }),
    );
    const connecting = start();
    await called(connectOverCDP);
    await vi.advanceTimersByTimeAsync(1000);
    expect(lines).toEqual([PERMISSION_LINE]);

    await vi.advanceTimersByTimeAsync(60_000);
    allow(connection());
    await connecting;
    expect(lines).toEqual([PERMISSION_LINE]);
  });

  it('says nothing when it connects at once', async () => {
    await start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(lines).toEqual([]);
  });

  it('asks to try again when it was not given, without repeating the address', async () => {
    connectOverCDP.mockRejectedValue(refusal(ADDRESS, 'Timeout 120000ms exceeded.'));
    const error = await failure(start());

    expect(error.message).toContain('Dia did not let HumanJS connect. Try again and choose Allow.');
    expect(`${error.stack}${error.cause}`).not.toContain('secret-id');
  });

  it('does not talk about permission when the browser was closed meanwhile', async () => {
    connectOverCDP.mockImplementation(async () => {
      // It drops the connection first, and lets go of its profile a moment later.
      findOpenBrowsers.mockResolvedValueOnce([dia]).mockResolvedValue([]);
      throw refusal(ADDRESS, 'Target page, context or browser has been closed');
    });
    const connecting = start();
    await called(connectOverCDP);
    await vi.advanceTimersByTimeAsync(500);

    await expect(connecting).rejects.toThrow('Dia was closed. Open it and try again.');
  });

  it('notices by itself that the browser was closed', async () => {
    connectOverCDP.mockReturnValue(new Promise(() => {}));
    const connecting = start();
    await called(connectOverCDP);
    findOpenBrowsers.mockResolvedValue([]);
    await vi.advanceTimersByTimeAsync(500);

    await expect(connecting).rejects.toThrow('Dia was closed. Open it and try again.');
  });

  it('does not talk about permission when it was given and a tab is stuck', async () => {
    connectOverCDP.mockRejectedValue(
      refusal(ADDRESS, `Timeout 120000ms exceeded.\n  - <ws connected> ${ADDRESS}`),
    );
    const error = await failure(start());

    expect(error.message).toBe(
      'Dia let HumanJS connect, but one of its tabs does not answer. ' +
        'Look for one that shows a dialog or is stuck, close it and try again.',
    );
  });
});

describe('a browser started by hand', () => {
  const cdpUrl = 'http://localhost:9222/?token=secret';

  it('is connected to without looking for one', async () => {
    expect(await start({ cdpUrl })).toMatchObject({ name: 'the browser' });
    expect(findOpenBrowsers).not.toHaveBeenCalled();
    expect(connectOverCDP).toHaveBeenCalledWith(cdpUrl, { noDefaults: true, timeout: 120_000 });
  });

  it('goes by the name it gives itself', async () => {
    connectOverCDP.mockResolvedValue(connection('Vivaldi/8.1.4087.50'));
    expect(await start({ cdpUrl })).toMatchObject({ name: 'Vivaldi' });
  });

  it('is named by its host only when it cannot be reached', async () => {
    connectOverCDP.mockRejectedValue(refusal(cdpUrl, 'connect ECONNREFUSED'));
    const error = await failure(start({ cdpUrl }));

    expect(error.message).toContain('localhost:9222');
    expect(`${error.stack}${error.cause}`).not.toContain('token');
  });

  it('needs an address, and does not repeat what is not one', async () => {
    for (const wrong of ['localhost:9222?token', 'token']) {
      const error = await failure(start({ cdpUrl: wrong }));
      expect(error.message).toContain('http://localhost:9222');
      expect(error.message).not.toContain('token');
    }
    expect(connectOverCDP).not.toHaveBeenCalled();
  });

  it('may ask for permission too', async () => {
    connectOverCDP.mockReturnValue(new Promise(() => {}));
    start({ cdpUrl });
    await called(connectOverCDP);
    await vi.advanceTimersByTimeAsync(1000);
    expect(lines).toEqual([
      'The browser at localhost:9222 has not answered yet. If it is asking for permission, choose Allow.',
    ]);
  });
});

describe('an older Playwright', () => {
  it.each([{}, { cdpUrl: 'http://localhost:9222' }])('is refused (%o)', async (options) => {
    playwright.version = '1.59.0';
    await expect(start(options)).rejects.toThrow(
      'Using your own browser needs Playwright 1.60 or later; this project has 1.59.0.',
    );
    expect(findOpenBrowsers).not.toHaveBeenCalled();
    expect(connectOverCDP).not.toHaveBeenCalled();
  });

  it.each(['1.60.0-alpha-2026-04-01', '1.65.2', '2.0.0'])('is not %s', async (version) => {
    playwright.version = version;
    await expect(start()).resolves.toBeDefined();
  });
});
