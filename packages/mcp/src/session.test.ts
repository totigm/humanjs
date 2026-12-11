import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserConfig, BrowserEngine, McpEnv } from './env';

// Fakes + mock fns, hoisted so the vi.mock factories below can use them.
const m = vi.hoisted(() => {
  const fakePage = { on: vi.fn(), off: vi.fn(), isClosed: vi.fn() };
  const fakeContext = { newPage: vi.fn(), pages: vi.fn(), close: vi.fn(), on: vi.fn() };
  const fakeBrowser = { newContext: vi.fn(), contexts: vi.fn(), close: vi.fn(), on: vi.fn() };
  return {
    fakePage,
    fakeContext,
    fakeBrowser,
    launch: vi.fn(),
    launchPersistentContext: vi.fn(),
    connectOverCDP: vi.fn(),
    firefoxLaunch: vi.fn(),
    firefoxLaunchPersistentContext: vi.fn(),
    camoufox: vi.fn(),
    loadOrCreateIdentity: vi.fn(),
    createHuman: vi.fn(),
    installMouseHelper: vi.fn(),
  };
});

vi.mock('playwright', () => ({
  chromium: {
    launch: m.launch,
    launchPersistentContext: m.launchPersistentContext,
    connectOverCDP: m.connectOverCDP,
  },
  firefox: {
    launch: m.firefoxLaunch,
    launchPersistentContext: m.firefoxLaunchPersistentContext,
  },
}));

vi.mock('camoufox', () => ({ Camoufox: m.camoufox }));

vi.mock('./camoufox-identity', () => ({
  hostCamoufoxOs: () => 'macos',
  loadOrCreateIdentity: m.loadOrCreateIdentity,
}));

vi.mock('@humanjs/playwright', () => ({
  createHuman: m.createHuman,
  installMouseHelper: m.installMouseHelper,
}));

import { DEFAULT_SESSION_ID, SessionManager } from './session';

function makeEnv(
  browser: BrowserConfig = { mode: 'ephemeral' },
  channel?: string,
  engine: BrowserEngine = 'chromium',
): McpEnv {
  return {
    personality: 'careful',
    speed: 'human',
    headless: true,
    outputDir: '/tmp/out',
    uploadDir: '/tmp/uploads',
    viewport: { width: 1440, height: 900 },
    autoInstall: true,
    engine,
    browser,
    channel,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.fakePage.isClosed.mockReturnValue(false);
  m.fakeContext.newPage.mockResolvedValue(m.fakePage);
  m.fakeContext.pages.mockReturnValue([m.fakePage]);
  m.fakeContext.close.mockResolvedValue(undefined);
  m.fakeBrowser.newContext.mockResolvedValue(m.fakeContext);
  m.fakeBrowser.contexts.mockReturnValue([m.fakeContext]);
  m.fakeBrowser.close.mockResolvedValue(undefined);
  m.launch.mockResolvedValue(m.fakeBrowser);
  m.launchPersistentContext.mockResolvedValue(m.fakeContext);
  m.connectOverCDP.mockResolvedValue(m.fakeBrowser);
  m.firefoxLaunch.mockResolvedValue(m.fakeBrowser);
  m.firefoxLaunchPersistentContext.mockResolvedValue(m.fakeContext);
  m.camoufox.mockResolvedValue(m.fakeBrowser);
  m.createHuman.mockResolvedValue({ personality: { name: 'careful' } });
  m.installMouseHelper.mockResolvedValue(undefined);
});

describe('SessionManager — ephemeral (default)', () => {
  it('lazily creates the default session on first get(), launching a browser', async () => {
    const mgr = new SessionManager(makeEnv());
    const session = await mgr.get();
    expect(session.id).toBe('default');
    expect(session.mode).toBe('ephemeral');
    expect(m.launch).toHaveBeenCalledTimes(1);
    expect(m.fakeBrowser.newContext).toHaveBeenCalledTimes(1);
    expect(m.installMouseHelper).toHaveBeenCalledWith(m.fakeContext);
  });

  it('reuses the default session (launches once)', async () => {
    const mgr = new SessionManager(makeEnv());
    const a = await mgr.get();
    const b = await mgr.get();
    expect(a).toBe(b);
    expect(m.launch).toHaveBeenCalledTimes(1);
  });

  it('supports multiple named sessions (a context each)', async () => {
    const mgr = new SessionManager(makeEnv());
    await mgr.get();
    await mgr.create('two', {});
    expect(
      mgr
        .list()
        .map((s) => s.id)
        .sort(),
    ).toEqual(['default', 'two']);
    expect(m.fakeBrowser.newContext).toHaveBeenCalledTimes(2);
  });

  it('throws for an unknown non-default session', async () => {
    const mgr = new SessionManager(makeEnv());
    await expect(mgr.get('ghost')).rejects.toThrow(/does not exist/i);
  });

  it('closeAll closes contexts and the browser', async () => {
    const mgr = new SessionManager(makeEnv());
    await mgr.get();
    await mgr.closeAll();
    expect(m.fakeContext.close).toHaveBeenCalled();
    expect(m.fakeBrowser.close).toHaveBeenCalledTimes(1);
  });
});

describe('SessionManager — proxy (Playwright engines)', () => {
  it('passes the proxy to launch()', async () => {
    const proxy = { server: 'socks5://proxy.local:1080' };
    const mgr = new SessionManager({ ...makeEnv(), proxy });
    await mgr.get();
    expect(m.launch).toHaveBeenCalledWith(expect.objectContaining({ proxy }));
  });

  it('passes the proxy to launchPersistentContext()', async () => {
    const proxy = { server: 'http://proxy.local:8080' };
    const mgr = new SessionManager({
      ...makeEnv({ mode: 'persistent', userDataDir: '/profile' }),
      proxy,
    });
    await mgr.get();
    expect(m.launchPersistentContext).toHaveBeenCalledWith(
      '/profile',
      expect.objectContaining({ proxy }),
    );
  });
});

describe('SessionManager — persistent', () => {
  const env = () => makeEnv({ mode: 'persistent', userDataDir: '/profile' });

  it('uses launchPersistentContext, not launch', async () => {
    const mgr = new SessionManager(env());
    const s = await mgr.get();
    expect(s.mode).toBe('persistent');
    expect(m.launchPersistentContext).toHaveBeenCalledWith('/profile', expect.any(Object));
    expect(m.launch).not.toHaveBeenCalled();
  });

  it('rejects a second named session (single shared browser)', async () => {
    const mgr = new SessionManager(env());
    await mgr.get();
    await expect(mgr.create('two', {})).rejects.toThrow(/single shared browser/i);
  });

  it('closeAll closes the persistent context but not a (nonexistent) browser', async () => {
    const mgr = new SessionManager(env());
    await mgr.get();
    await mgr.closeAll();
    expect(m.fakeContext.close).toHaveBeenCalled();
    expect(m.fakeBrowser.close).not.toHaveBeenCalled();
  });
});

describe('SessionManager — CDP attach', () => {
  const env = () => makeEnv({ mode: 'cdp', cdpUrl: 'http://localhost:9222' });

  it('connects over CDP and reuses the existing context', async () => {
    const mgr = new SessionManager(env());
    const s = await mgr.get();
    expect(s.mode).toBe('cdp');
    expect(m.connectOverCDP).toHaveBeenCalledWith('http://localhost:9222');
    expect(m.fakeBrowser.newContext).not.toHaveBeenCalled(); // reused contexts()[0]
  });

  it('NEVER closes the attached browser on teardown', async () => {
    const mgr = new SessionManager(env());
    await mgr.get();
    await mgr.closeAll();
    expect(m.fakeBrowser.close).not.toHaveBeenCalled();
    expect(m.fakeContext.close).not.toHaveBeenCalled();
  });
});

describe('SessionManager — runtime persistence override', () => {
  it('flips effective mode to persistent and reports it via browserInfo', async () => {
    const mgr = new SessionManager(makeEnv());
    expect(mgr.browserInfo().mode).toBe('ephemeral');
    mgr.setPersistOverride('/runtime-profile');
    const info = mgr.browserInfo();
    expect(info.mode).toBe('persistent');
    expect(info.userDataDir).toBe('/runtime-profile');
  });

  it('applies the override on the next browser start', async () => {
    const mgr = new SessionManager(makeEnv());
    mgr.setPersistOverride('/runtime-profile');
    const s = await mgr.get();
    expect(s.mode).toBe('persistent');
    expect(m.launchPersistentContext).toHaveBeenCalledWith('/runtime-profile', expect.any(Object));
  });
});

describe('SessionManager — Firefox engine', () => {
  it('launches Firefox, not Chromium, for an ephemeral session', async () => {
    const mgr = new SessionManager(makeEnv({ mode: 'ephemeral' }, undefined, 'firefox'));
    await mgr.get();
    expect(m.firefoxLaunch).toHaveBeenCalledTimes(1);
    expect(m.launch).not.toHaveBeenCalled();
    // `channel` is Chromium-only; it must not leak into Firefox launch opts.
    expect(m.firefoxLaunch.mock.calls[0]?.[0]).toEqual({ headless: true, channel: undefined });
  });

  it('routes through the proxy and matches geo to its exit IP', async () => {
    const proxy = { server: 'http://proxy.local:8080', username: 'u', password: 'p' };
    const mgr = new SessionManager({
      ...makeEnv({ mode: 'ephemeral' }, undefined, 'camoufox'),
      proxy,
    });
    await mgr.get();
    expect(m.camoufox).toHaveBeenCalledWith({ headless: true, os: 'macos', proxy, geoip: true });
    // The server is reported, the credentials are not.
    expect(mgr.browserInfo().proxy).toBe('http://proxy.local:8080');
  });

  it('reports the engine through browserInfo', () => {
    const mgr = new SessionManager(makeEnv({ mode: 'ephemeral' }, undefined, 'firefox'));
    expect(mgr.browserInfo().engine).toBe('firefox');
  });

  it('uses firefox.launchPersistentContext for a persistent profile', async () => {
    const mgr = new SessionManager(
      makeEnv({ mode: 'persistent', userDataDir: '/profile' }, undefined, 'firefox'),
    );
    await mgr.get();
    expect(m.firefoxLaunchPersistentContext).toHaveBeenCalledWith(
      '/profile',
      expect.objectContaining({ headless: true, viewport: { width: 1440, height: 900 } }),
    );
    expect(m.launchPersistentContext).not.toHaveBeenCalled();
  });
});

describe('SessionManager — Camoufox engine', () => {
  it('launches through Camoufox(), not Chromium or plain Firefox', async () => {
    const mgr = new SessionManager(makeEnv({ mode: 'ephemeral' }, undefined, 'camoufox'));
    await mgr.get();
    expect(m.camoufox).toHaveBeenCalledTimes(1);
    expect(m.camoufox).toHaveBeenCalledWith({ headless: true, os: 'macos' });
    expect(m.launch).not.toHaveBeenCalled();
    expect(m.firefoxLaunch).not.toHaveBeenCalled();
  });

  it('leaves Camoufox humanization off — HumanJS owns input pacing', async () => {
    const mgr = new SessionManager(makeEnv({ mode: 'ephemeral' }, undefined, 'camoufox'));
    await mgr.get();
    expect(m.camoufox.mock.calls[0]?.[0]).not.toHaveProperty('humanize');
  });

  it('passes persistent_context + user_data_dir for a persistent profile', async () => {
    m.camoufox.mockResolvedValue(m.fakeContext);
    const fingerprint = { navigator: { language: 'en-US' } };
    m.loadOrCreateIdentity.mockResolvedValue({
      version: 1,
      os: 'macos',
      locale: 'en-US',
      fingerprint,
    });
    const mgr = new SessionManager(
      makeEnv({ mode: 'persistent', userDataDir: '/profile' }, undefined, 'camoufox'),
    );
    await mgr.get();
    // The saved identity is reused, so the profile keeps one device across runs.
    expect(m.loadOrCreateIdentity).toHaveBeenCalledWith('/profile', { width: 1440, height: 900 });
    expect(m.camoufox).toHaveBeenCalledWith({
      headless: true,
      os: 'macos',
      fingerprint,
      locale: 'en-US',
      persistent_context: true,
      user_data_dir: '/profile',
      viewport: { width: 1440, height: 900 },
    });
  });

  it('reports the engine through browserInfo', () => {
    const mgr = new SessionManager(makeEnv({ mode: 'ephemeral' }, undefined, 'camoufox'));
    expect(mgr.browserInfo().engine).toBe('camoufox');
  });
});

describe('SessionManager — observability', () => {
  it('gives every session its own console and network buffers', async () => {
    const mgr = new SessionManager(makeEnv());
    const session = await mgr.get();
    expect(session.observers.console.size).toBe(0);
    expect(session.observers.network.size).toBe(0);
  });

  it('subscribes to the page events the inspection tools read from', async () => {
    const mgr = new SessionManager(makeEnv());
    await mgr.get();
    const events = m.fakePage.on.mock.calls.map((call) => call[0]);
    // pageerror matters as much as console: an uncaught exception never
    // arrives as a console message, and it is the most useful signal.
    expect(events).toEqual(
      expect.arrayContaining(['console', 'pageerror', 'request', 'response', 'requestfailed']),
    );
  });

  it('unsubscribes every page listener when the session closes', async () => {
    const mgr = new SessionManager(makeEnv());
    await mgr.get();
    const attached = m.fakePage.on.mock.calls.map((call) => call[0]);
    await mgr.close(DEFAULT_SESSION_ID);
    // A CDP-attached page outlives the session, so a listener left behind
    // would keep feeding a buffer nobody can read for the life of the
    // browser — and trip Node's max-listeners warning after a dozen.
    const removed = m.fakePage.off.mock.calls.map((call) => call[0]);
    expect(removed).toEqual(attached);
  });

  it('tolerates a second detach rather than double-unsubscribing', async () => {
    const mgr = new SessionManager(makeEnv());
    const session = await mgr.get();
    await mgr.close(DEFAULT_SESSION_ID);
    const afterClose = m.fakePage.off.mock.calls.length;
    session.observers.detach();
    expect(m.fakePage.off.mock.calls.length).toBe(afterClose);
  });
});

/** The handler a fake registered for `event` via `.on(event, fn)`. */
function handlerFor(on: ReturnType<typeof vi.fn>, event: string): () => void {
  const call = [...on.mock.calls].reverse().find((c: unknown[]) => c[0] === event);
  if (!call) throw new Error(`no '${event}' listener registered`);
  return call[1] as () => void;
}

describe('SessionManager — recovery after the browser is closed', () => {
  it('replaces the default session when its tab/window was closed', async () => {
    const mgr = new SessionManager(makeEnv());
    const first = await mgr.get();
    m.fakePage.isClosed.mockReturnValueOnce(true);
    const second = await mgr.get();
    expect(second).not.toBe(first);
    expect(m.fakeContext.close).toHaveBeenCalledTimes(1); // the orphaned context
    expect(m.fakeBrowser.newContext).toHaveBeenCalledTimes(2);
    expect(m.launch).toHaveBeenCalledTimes(1); // browser still alive — reused
  });

  it('relaunches the browser after it disconnects (crash or quit)', async () => {
    const mgr = new SessionManager(makeEnv());
    const first = await mgr.get();
    handlerFor(m.fakeBrowser.on, 'disconnected')();
    handlerFor(m.fakeContext.on, 'close')();
    expect(mgr.browserInfo().browserRunning).toBe(false);
    // A fresh context, since the old one is marked closed.
    const freshContext = { ...m.fakeContext, on: vi.fn() };
    m.fakeBrowser.newContext.mockResolvedValueOnce(freshContext);
    const second = await mgr.get();
    expect(second).not.toBe(first);
    expect(second.context).toBe(freshContext);
    expect(m.launch).toHaveBeenCalledTimes(2);
    // The dead context isn't closed again.
    expect(m.fakeContext.close).not.toHaveBeenCalled();
  });

  it('relaunches the persistent context after it closes', async () => {
    const mgr = new SessionManager(makeEnv({ mode: 'persistent', userDataDir: '/profile' }));
    await mgr.get();
    handlerFor(m.fakeContext.on, 'close')();
    const freshContext = { ...m.fakeContext, on: vi.fn() };
    m.launchPersistentContext.mockResolvedValueOnce(freshContext);
    const second = await mgr.get();
    expect(second.context).toBe(freshContext);
    expect(m.launchPersistentContext).toHaveBeenCalledTimes(2);
  });

  it('tells the caller a lost named session must be recreated', async () => {
    const mgr = new SessionManager(makeEnv());
    await mgr.create('two', {});
    m.fakePage.isClosed.mockReturnValue(true);
    await expect(mgr.get('two')).rejects.toThrow(/was lost/i);
    expect(mgr.list()).toEqual([]);
  });
});
