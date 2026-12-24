import { beforeEach, describe, expect, it, vi } from 'vitest';

// Fakes + mock fns, hoisted so the vi.mock factory below can use them.
const m = vi.hoisted(() => {
  const fakePage = { goto: vi.fn(), frames: vi.fn((): unknown[] => []) };
  const fakeContext = { newPage: vi.fn(), pages: vi.fn(), close: vi.fn() };
  const fakeBrowser = { newContext: vi.fn(), contexts: vi.fn(), close: vi.fn() };
  const fakeRecording = { save: vi.fn(), dispose: vi.fn() };
  const fakeHuman = { record: vi.fn() };
  return {
    fakePage,
    fakeContext,
    fakeBrowser,
    fakeRecording,
    fakeHuman,
    launch: vi.fn(),
    launchPersistentContext: vi.fn(),
    connectOverCDP: vi.fn(),
    createHuman: vi.fn(),
    installMouseHelper: vi.fn(),
    resolveFfmpeg: vi.fn(),
  };
});

vi.mock('@humanjs/playwright', async (importOriginal) => ({
  // What a filename means is the library's to say; only the browser is faked.
  ...(await importOriginal<typeof import('@humanjs/playwright')>()),
  chromium: {
    launch: m.launch,
    launchPersistentContext: m.launchPersistentContext,
    connectOverCDP: m.connectOverCDP,
  },
  createHuman: m.createHuman,
  installMouseHelper: m.installMouseHelper,
  resolveFfmpeg: m.resolveFfmpeg,
}));

import { record } from './index';

beforeEach(() => {
  vi.clearAllMocks();
  m.fakePage.goto.mockResolvedValue(undefined);
  m.fakePage.frames.mockReturnValue([]);
  m.fakeContext.newPage.mockResolvedValue(m.fakePage);
  m.fakeContext.pages.mockReturnValue([m.fakePage]);
  m.fakeContext.close.mockResolvedValue(undefined);
  m.fakeBrowser.newContext.mockResolvedValue(m.fakeContext);
  m.fakeBrowser.contexts.mockReturnValue([m.fakeContext]);
  m.fakeBrowser.close.mockResolvedValue(undefined);
  m.launch.mockResolvedValue(m.fakeBrowser);
  m.launchPersistentContext.mockResolvedValue(m.fakeContext);
  m.connectOverCDP.mockResolvedValue(m.fakeBrowser);
  m.installMouseHelper.mockResolvedValue(undefined);
  m.resolveFfmpeg.mockResolvedValue('/usr/bin/ffmpeg');
  m.fakeRecording.save.mockImplementation(async (path: string) => path);
  m.fakeRecording.dispose.mockResolvedValue(undefined);
  // human.record runs the callback (so the user's fn is exercised) and
  // resolves with the fake Recording.
  m.fakeHuman.record.mockImplementation(async (_opts: unknown, cb: () => Promise<void>) => {
    await cb();
    return m.fakeRecording;
  });
  m.createHuman.mockResolvedValue(m.fakeHuman);
});

describe('record — ephemeral (default)', () => {
  it('launches a fresh browser + context and closes both on finish', async () => {
    const fn = vi.fn().mockResolvedValue(undefined);
    const rec = await record(fn);
    expect(rec).toBe(m.fakeRecording);
    expect(fn).toHaveBeenCalledWith(m.fakeHuman, m.fakePage);
    expect(m.launch).toHaveBeenCalledTimes(1);
    expect(m.fakeBrowser.newContext).toHaveBeenCalledTimes(1);
    expect(m.installMouseHelper).toHaveBeenCalledWith(m.fakeContext, undefined);
    expect(m.fakeContext.close).toHaveBeenCalled();
    expect(m.fakeBrowser.close).toHaveBeenCalled();
    expect(m.launchPersistentContext).not.toHaveBeenCalled();
    expect(m.connectOverCDP).not.toHaveBeenCalled();
  });

  it('forwards the channel to launch', async () => {
    await record({ channel: 'chrome' }, vi.fn().mockResolvedValue(undefined));
    expect(m.launch).toHaveBeenCalledWith(expect.objectContaining({ channel: 'chrome' }));
  });

  it('skips the cursor overlay when cursor:false', async () => {
    await record({ cursor: false }, vi.fn().mockResolvedValue(undefined));
    expect(m.installMouseHelper).not.toHaveBeenCalled();
  });

  it('leaves opening the url to the recording, which writes it down', async () => {
    await record({ url: 'https://a.test/' }, vi.fn().mockResolvedValue(undefined));
    expect(m.fakeHuman.record).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://a.test/' }),
      expect.any(Function),
    );
    expect(m.fakePage.goto).not.toHaveBeenCalled();
  });

  it('closes the browser when the page never opened', async () => {
    m.fakeBrowser.newContext.mockRejectedValue(new Error('storageState file is missing'));
    m.fakeBrowser.contexts.mockReturnValue([]);
    await expect(record(vi.fn())).rejects.toThrowError('storageState file is missing');
    expect(m.fakeBrowser.close).toHaveBeenCalledTimes(1);
  });
});

describe('record — output', () => {
  const recordOptions = () => m.fakeHuman.record.mock.calls[0]?.[0];

  it.each(['demo.mp4', 'demo.webm', 'demo.gif'])('captures frames for %s', async (output) => {
    await record({ output }, vi.fn().mockResolvedValue(undefined));
    expect(recordOptions()).toMatchObject({ video: true, quality: 'high' });
    expect(m.fakeRecording.save).toHaveBeenCalledWith(output);
  });

  it.each(['flow.json', 'flow.spec.ts', 'flow.ts'])(
    'saves %s without capturing frames, or needing ffmpeg',
    async (output) => {
      m.resolveFfmpeg.mockRejectedValue(new Error('no ffmpeg'));
      await record({ output }, vi.fn().mockResolvedValue(undefined));
      expect(recordOptions()).toMatchObject({ video: false });
      expect(m.fakeRecording.save).toHaveBeenCalledWith(output);
    },
  );

  it('saves nothing when no output was asked for', async () => {
    await record(vi.fn().mockResolvedValue(undefined));
    expect(recordOptions()).toMatchObject({ video: false });
    expect(m.fakeRecording.save).not.toHaveBeenCalled();
  });

  it('refuses an unsupported extension before opening a browser', async () => {
    await expect(record({ output: 'demo.avi' }, vi.fn())).rejects.toThrowError(/not supported/);
    expect(m.launch).not.toHaveBeenCalled();
  });

  it('finds out that ffmpeg is missing before opening a browser', async () => {
    m.resolveFfmpeg.mockRejectedValue(new Error('no ffmpeg'));
    await expect(record({ output: 'demo.mp4' }, vi.fn())).rejects.toThrowError('no ffmpeg');
    expect(m.launch).not.toHaveBeenCalled();
  });

  it('frees the frames of a take it could not save', async () => {
    m.fakeRecording.save.mockRejectedValue(new Error('disk full'));
    await expect(
      record({ output: 'demo.mp4' }, vi.fn().mockResolvedValue(undefined)),
    ).rejects.toThrowError('disk full');
    expect(m.fakeRecording.dispose).toHaveBeenCalled();
    expect(m.fakeBrowser.close).toHaveBeenCalled();
  });
});

describe('record — persistent profile (userDataDir)', () => {
  it('uses launchPersistentContext and closes that context (no separate browser)', async () => {
    await record({ userDataDir: '/profile' }, vi.fn().mockResolvedValue(undefined));
    expect(m.launchPersistentContext).toHaveBeenCalledWith('/profile', expect.any(Object));
    expect(m.launch).not.toHaveBeenCalled();
    expect(m.fakeContext.close).toHaveBeenCalled();
    expect(m.fakeBrowser.close).not.toHaveBeenCalled();
  });

  it('closes it when the page never opened', async () => {
    m.installMouseHelper.mockRejectedValue(new Error('no overlay'));
    await expect(record({ userDataDir: '/profile' }, vi.fn())).rejects.toThrowError('no overlay');
    expect(m.fakeContext.close).toHaveBeenCalledTimes(1);
  });
});

describe('record — CDP attach (cdpUrl)', () => {
  // That disconnecting leaves the browser running is Playwright's behaviour,
  // not ours, so it is proven against a real one in the integration suite.
  it('connects over CDP, reuses the existing context, and only disconnects', async () => {
    await record({ cdpUrl: 'http://localhost:9222' }, vi.fn().mockResolvedValue(undefined));
    expect(m.connectOverCDP).toHaveBeenCalledWith('http://localhost:9222');
    expect(m.fakeBrowser.newContext).not.toHaveBeenCalled(); // reused contexts()[0]
    expect(m.fakeContext.close).not.toHaveBeenCalled();
    expect(m.fakeBrowser.close).toHaveBeenCalledTimes(1);
  });

  it('takes a cursor off their page only when it put one there', async () => {
    const evaluate = vi.fn().mockResolvedValue(undefined);
    m.fakePage.frames.mockReturnValue([{ evaluate }]);
    const cdpUrl = 'http://localhost:9222';
    await record({ cdpUrl, cursor: false }, vi.fn().mockResolvedValue(undefined));
    expect(evaluate).not.toHaveBeenCalled();
    await record({ cdpUrl }, vi.fn().mockResolvedValue(undefined));
    expect(evaluate).toHaveBeenCalledTimes(1);
  });

  it('disconnects even when a tab of theirs does not answer', async () => {
    m.fakePage.frames.mockReturnValueOnce([{ evaluate: () => new Promise(() => undefined) }]);
    await record({ cdpUrl: 'http://localhost:9222' }, vi.fn().mockResolvedValue(undefined));
    expect(m.fakeBrowser.close).toHaveBeenCalledTimes(1);
  });

  it('disconnects when the page never opened', async () => {
    m.installMouseHelper.mockRejectedValue(new Error('no overlay'));
    await expect(record({ cdpUrl: 'http://localhost:9222' }, vi.fn())).rejects.toThrowError(
      'no overlay',
    );
    expect(m.fakeContext.close).not.toHaveBeenCalled();
    expect(m.fakeBrowser.close).toHaveBeenCalledTimes(1);
  });

  it('takes precedence over userDataDir', async () => {
    await record(
      { cdpUrl: 'http://localhost:9222', userDataDir: '/profile' },
      vi.fn().mockResolvedValue(undefined),
    );
    expect(m.connectOverCDP).toHaveBeenCalled();
    expect(m.launchPersistentContext).not.toHaveBeenCalled();
  });
});
