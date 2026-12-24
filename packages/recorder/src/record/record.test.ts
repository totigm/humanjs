import { beforeEach, describe, expect, it, vi } from 'vitest';

// Fakes + mock fns, hoisted so the vi.mock factory below can use them.
const m = vi.hoisted(() => {
  const fakePage = { goto: vi.fn() };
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
    openInMyBrowser: vi.fn(),
    closeWindow: vi.fn(),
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
  },
  openInMyBrowser: m.openInMyBrowser,
  createHuman: m.createHuman,
  installMouseHelper: m.installMouseHelper,
  resolveFfmpeg: m.resolveFfmpeg,
}));

import { record } from './index';

beforeEach(() => {
  vi.clearAllMocks();
  m.fakePage.goto.mockResolvedValue(undefined);
  m.fakeContext.newPage.mockResolvedValue(m.fakePage);
  m.fakeContext.pages.mockReturnValue([m.fakePage]);
  m.fakeContext.close.mockResolvedValue(undefined);
  m.fakeBrowser.newContext.mockResolvedValue(m.fakeContext);
  m.fakeBrowser.contexts.mockReturnValue([m.fakeContext]);
  m.fakeBrowser.close.mockResolvedValue(undefined);
  m.launch.mockResolvedValue(m.fakeBrowser);
  m.launchPersistentContext.mockResolvedValue(m.fakeContext);
  m.closeWindow.mockResolvedValue(undefined);
  m.openInMyBrowser.mockResolvedValue({
    name: 'Chromium',
    page: m.fakePage,
    close: m.closeWindow,
  });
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
    expect(m.openInMyBrowser).not.toHaveBeenCalled();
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

describe('record — a browser that is already open (cdpUrl, myBrowser)', () => {
  const nothing = vi.fn().mockResolvedValue(undefined);
  const cdpUrl = 'http://localhost:9222';
  const opened = () => m.openInMyBrowser.mock.calls[0]?.[0];

  it.each([
    ['cdpUrl', { cdpUrl }, { cdpUrl }],
    ['myBrowser: true', { myBrowser: true }, {}],
    ["myBrowser: 'dia'", { myBrowser: 'dia' }, { browser: 'dia' }],
  ] as const)('records in a window of its own with %s', async (_, options, asked) => {
    const fn = vi.fn().mockResolvedValue(undefined);
    await record(options, fn);
    expect(m.openInMyBrowser).toHaveBeenCalledTimes(1);
    expect(opened()).toEqual(asked);
    expect(fn).toHaveBeenCalledWith(m.fakeHuman, m.fakePage);
    expect(m.closeWindow).toHaveBeenCalledTimes(1);
    expect(m.launch).not.toHaveBeenCalled();
    expect(m.launchPersistentContext).not.toHaveBeenCalled();
  });

  it.each([false, { color: 'red' }])('leaves the cursor %o to the window', async (cursor) => {
    await record({ myBrowser: true, cursor }, nothing);
    expect(opened()).toEqual({ cursor });
    expect(m.installMouseHelper).not.toHaveBeenCalled();
  });

  it('takes cdpUrl before myBrowser, and myBrowser before userDataDir', async () => {
    await record({ cdpUrl, myBrowser: true, userDataDir: '/profile' }, nothing);
    expect(opened()).toEqual({ cdpUrl });
    m.openInMyBrowser.mockClear();
    await record({ myBrowser: true, userDataDir: '/profile' }, nothing);
    expect(opened()).toEqual({});
    expect(m.launchPersistentContext).not.toHaveBeenCalled();
  });

  it('launches a browser with myBrowser: false', async () => {
    await record({ myBrowser: false }, nothing);
    expect(m.openInMyBrowser).not.toHaveBeenCalled();
    expect(m.launch).toHaveBeenCalledTimes(1);
  });

  it('closes its window when the callback throws', async () => {
    const fails = () => Promise.reject(new Error('boom'));
    await expect(record({ myBrowser: true }, fails)).rejects.toThrowError('boom');
    expect(m.closeWindow).toHaveBeenCalledTimes(1);
  });

  // The library's `close` gives up on a browser that hangs without rejecting. This
  // is for whatever else could make it reject.
  it('keeps the recording even if closing rejects', async () => {
    m.closeWindow.mockRejectedValue(new Error('the connection broke'));
    await expect(record({ myBrowser: 'dia', output: 'demo.mp4' }, nothing)).resolves.toBe(
      m.fakeRecording,
    );
    expect(m.fakeRecording.dispose).not.toHaveBeenCalled();
  });

  it('says why there is no window, and launches nothing instead', async () => {
    m.openInMyBrowser.mockRejectedValue(new Error('Dia is not open. Open it and try again.'));
    await expect(record({ myBrowser: 'dia' }, nothing)).rejects.toThrowError('Dia is not open.');
    expect(m.launch).not.toHaveBeenCalled();
  });
});
