import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type BrowserConfig, DEFAULT_PERSIST_DIR, type McpEnv, namedProfileDir } from './env';

// Fakes + mock fns, hoisted so the vi.mock factories below can use them.
const m = vi.hoisted(() => {
  const fakePage = {
    on: vi.fn(),
    off: vi.fn(),
    setDefaultTimeout: vi.fn(),
    setDefaultNavigationTimeout: vi.fn(),
  };
  const fakeContext = { newPage: vi.fn(), pages: vi.fn(), close: vi.fn() };
  const fakeBrowser = { newContext: vi.fn(), contexts: vi.fn(), close: vi.fn() };
  return {
    fakePage,
    fakeContext,
    fakeBrowser,
    launch: vi.fn(),
    launchPersistentContext: vi.fn(),
    connectOverCDP: vi.fn(),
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
}));

vi.mock('@humanjs/playwright', async (importOriginal) => ({
  // The real wording: the note an agent reads is built from it.
  describeTargetShifts: (await importOriginal<typeof import('@humanjs/playwright')>())
    .describeTargetShifts,
  createHuman: m.createHuman,
  installMouseHelper: m.installMouseHelper,
}));

import {
  DEFAULT_SESSION_ID,
  navigationTimeoutMs,
  SessionManager,
  targetShiftNote,
  withNotes,
} from './session';

function makeEnv(browser: BrowserConfig = { mode: 'ephemeral' }, channel?: string): McpEnv {
  return {
    personality: 'careful',
    speed: 'human',
    headless: true,
    outputDir: '/tmp/out',
    uploadDir: '/tmp/uploads',
    allowFileUrls: false,
    viewport: { width: 1440, height: 900 },
    autoInstall: true,
    actionTimeoutMs: 5000,
    browser,
    channel,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.fakeContext.newPage.mockResolvedValue(m.fakePage);
  m.fakeContext.pages.mockReturnValue([m.fakePage]);
  m.fakeContext.close.mockResolvedValue(undefined);
  m.fakeBrowser.newContext.mockResolvedValue(m.fakeContext);
  m.fakeBrowser.contexts.mockReturnValue([m.fakeContext]);
  m.fakeBrowser.close.mockResolvedValue(undefined);
  m.launch.mockResolvedValue(m.fakeBrowser);
  m.launchPersistentContext.mockResolvedValue(m.fakeContext);
  m.connectOverCDP.mockResolvedValue(m.fakeBrowser);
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
    mgr.enablePersistence('work');
    const info = mgr.browserInfo();
    expect(info.mode).toBe('persistent');
    expect(info.userDataDir).toBe(namedProfileDir('work'));
  });

  it('applies the override on the next browser start', async () => {
    const mgr = new SessionManager(makeEnv());
    mgr.enablePersistence();
    const s = await mgr.get();
    expect(s.mode).toBe('persistent');
    expect(m.launchPersistentContext).toHaveBeenCalledWith(DEFAULT_PERSIST_DIR, expect.any(Object));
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

describe('SessionManager — what an agent is told', () => {
  it('gives actions a short timeout and navigation a long one', async () => {
    const mgr = new SessionManager(makeEnv());
    await mgr.get();
    expect(m.fakePage.setDefaultTimeout).toHaveBeenCalledWith(5000);
    expect(m.fakePage.setDefaultNavigationTimeout).toHaveBeenCalledWith(30_000);
  });

  it('builds every Human with the target-shift plugin, recreated ones included', async () => {
    const mgr = new SessionManager(makeEnv());
    await mgr.get();
    await mgr.setSpeed(undefined, 'fast');
    for (const [, options] of m.createHuman.mock.calls) {
      expect(options.plugins.map((p: { name: string }) => p.name)).toEqual([
        'humanjs-mcp:target-shift-notes',
      ]);
    }
    expect(m.createHuman).toHaveBeenCalledTimes(2);
  });

  it('turns a reported shift into a note on the session', async () => {
    const mgr = new SessionManager(makeEnv());
    const session = await mgr.get();
    const [, options] = m.createHuman.mock.calls[0] ?? [];
    const notes = await withNotes(session, async () => {
      await options.plugins[0].afterAction(
        { type: 'click' },
        { type: 'click', durationMs: 900, targetShifts: [{ dx: 0, dy: 60 }] },
      );
    });
    expect(notes).toEqual([
      targetShiftNote('target moved 60px down while the cursor was on its way to it'),
    ]);
  });

  it('says nothing when the page held still', async () => {
    const mgr = new SessionManager(makeEnv());
    const session = await mgr.get();
    const [, options] = m.createHuman.mock.calls[0] ?? [];
    const notes = await withNotes(session, async () => {
      await options.plugins[0].afterAction({ type: 'click' }, { type: 'click', durationMs: 900 });
    });
    expect(notes).toEqual([]);
  });
});

describe('withNotes', () => {
  it("does not attribute an earlier action's note to this one", async () => {
    const session = { notes: ['stale'] };
    expect(await withNotes(session, async () => {})).toEqual([]);
  });

  it('leaves the session empty afterwards', async () => {
    const session = { notes: [] as string[] };
    await withNotes(session, async () => {
      session.notes.push('x');
    });
    expect(session.notes).toEqual([]);
  });
});

describe('navigationTimeoutMs', () => {
  it("never drops below Playwright's 30s", () => {
    expect(navigationTimeoutMs(5000)).toBe(30_000);
  });

  it('follows a longer action timeout', () => {
    expect(navigationTimeoutMs(45_000)).toBe(45_000);
  });

  it('keeps 0 as "wait forever"', () => {
    expect(navigationTimeoutMs(0)).toBe(0);
  });
});

describe('targetShiftNote', () => {
  it('says the action landed, why the page is suspect, and what to do', () => {
    const note = targetShiftNote('target moved 60px down while the cursor was on its way to it');
    expect(note).toMatch(/^note: the target moved 60px down/);
    expect(note).toContain('take a fresh one before acting on coordinates');
  });
});
