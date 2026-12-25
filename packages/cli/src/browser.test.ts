import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  autoInstallAllowed,
  classifyLaunchError,
  type Host,
  headlessCommand,
  lacksDisplay,
  launchingPlaywright,
  noDisplayMessage,
  opening,
  SetupError,
} from './browser';

/**
 * Playwright's real messages, taken from failed launches on 1.64 and 1.65
 * rather than paraphrased (paths shortened, call logs trimmed). The
 * classifier matches on their wording, so a paraphrase would test a string
 * Playwright never produces.
 */
const MISSING_BROWSER = `browserType.launch: Executable doesn't exist at /home/u/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell
╔════════════════════════════════════════════════════════════╗
║ Looks like Playwright was just installed or updated.       ║
║ Please run the following command to download new browsers: ║
║                                                            ║
║     npx playwright install                                 ║
║                                                            ║
║ <3 Playwright Team                                         ║
╚════════════════════════════════════════════════════════════╝`;

const NO_DISPLAY = `browserType.launch: Target page, context or browser has been closed
Browser logs:

╔════════════════════════════════════════════════════════════════════════════════════════════════╗
║ Looks like you launched a headed browser without having a XServer running.                     ║
║ Set either 'headless: true' or use 'xvfb-run <your-playwright-app>' before running Playwright. ║
║                                                                                                ║
║ <3 Playwright Team                                                                             ║
╚════════════════════════════════════════════════════════════════════════════════════════════════╝
Call log:
  - <launching> /home/u/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome --disable-field-trial-config`;

const MISSING_SYSTEM_LIBRARIES = `browserType.launch:
╔══════════════════════════════════════════════════════╗
║ Host system is missing dependencies to run browsers. ║
║ Please install them with the following command:      ║
║                                                      ║
║     sudo npx playwright install-deps                 ║
║                                                      ║
║ <3 Playwright Team                                   ║
╚══════════════════════════════════════════════════════╝`;

const UNLOADABLE = `browserType.launch: Target page, context or browser has been closed
Browser logs:

<launching> /root/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux-arm64/chrome-headless-shell --disable-field-trial-config
<launched> pid=213
[pid=213][err] /root/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux-arm64/chrome-headless-shell: error while loading shared libraries: libnspr4.so: cannot open shared object file: No such file or directory
Call log:
  - <launched> pid=213`;

const MISSING_CHANNEL = `browserType.launch: Chromium distribution 'chrome' is not found at /opt/google/chrome/chrome
Run "npx playwright install chrome"`;

describe('classifyLaunchError', () => {
  it('recognises a browser that was never downloaded', () => {
    expect(classifyLaunchError(new Error(MISSING_BROWSER))).toBe('missing-browser');
  });

  it('recognises a headed launch with no display', () => {
    expect(classifyLaunchError(new Error(NO_DISPLAY))).toBe('no-display');
  });

  it("recognises Chromium's own wording, should Playwright stop rewriting it", () => {
    const raw = '[1:1:ERROR:ozone_platform_x11.cc(245)] Missing X server or $DISPLAY';
    expect(classifyLaunchError(new Error(raw))).toBe('no-display');
  });

  it('recognises missing system libraries in both forms, and not as a missing browser', () => {
    // Playwright's own check says "playwright install" too, and downloading
    // Chromium would not fix it — only delay the real message by a minute.
    expect(classifyLaunchError(new Error(MISSING_SYSTEM_LIBRARIES))).toBe('missing-libraries');
    expect(classifyLaunchError(new Error(UNLOADABLE))).toBe('missing-libraries');
  });

  it('does not mistake a missing branded channel for a missing browser', () => {
    expect(classifyLaunchError(new Error(MISSING_CHANNEL))).toBeNull();
  });

  it('leaves every other failure alone', () => {
    expect(classifyLaunchError(new Error('page.goto: Timeout 30000ms exceeded.'))).toBeNull();
    expect(classifyLaunchError(new Error('net::ERR_NAME_NOT_RESOLVED'))).toBeNull();
    expect(classifyLaunchError('a string, not an Error')).toBeNull();
    expect(classifyLaunchError(undefined)).toBeNull();
  });
});

describe('lacksDisplay', () => {
  it('is true on Linux with neither display variable set', () => {
    expect(lacksDisplay('linux', {})).toBe(true);
    expect(lacksDisplay('linux', { DISPLAY: '' })).toBe(true);
  });

  it('is false on Linux once either display is named', () => {
    expect(lacksDisplay('linux', { DISPLAY: ':0' })).toBe(false);
    expect(lacksDisplay('linux', { WAYLAND_DISPLAY: 'wayland-0' })).toBe(false);
  });

  it('is never true elsewhere, where the variables mean nothing', () => {
    expect(lacksDisplay('darwin', {})).toBe(false);
    expect(lacksDisplay('win32', {})).toBe(false);
  });
});

describe('headlessCommand', () => {
  it('adds --headless, and a recording for a demo that had none', () => {
    expect(headlessCommand(['demo', 'https://example.com'])).toBe(
      'npx @humanjs/cli demo https://example.com --headless --record tour.gif',
    );
  });

  it('keeps the recording a demo already asked for', () => {
    expect(headlessCommand(['demo', 'https://example.com', '--record', 'mine.mp4'])).toBe(
      'npx @humanjs/cli demo https://example.com --record mine.mp4 --headless',
    );
    expect(headlessCommand(['demo', 'https://example.com', '--record=mine.mp4'])).toBe(
      'npx @humanjs/cli demo https://example.com --record=mine.mp4 --headless',
    );
  });

  it('adds only --headless for commands whose result is not the window', () => {
    expect(headlessCommand(['check', 'https://example.com'])).toBe(
      'npx @humanjs/cli check https://example.com --headless',
    );
    expect(headlessCommand(['replay', 'flow.json', '--timeout', '5000'])).toBe(
      'npx @humanjs/cli replay flow.json --timeout 5000 --headless',
    );
    expect(headlessCommand(['compare', 'https://example.com'])).toBe(
      'npx @humanjs/cli compare https://example.com --headless',
    );
    expect(headlessCommand(['run', 'flow.ts'])).toBe('npx @humanjs/cli run flow.ts --headless');
  });

  it('drops an explicit --headed rather than contradicting it', () => {
    expect(headlessCommand(['check', 'https://example.com', '--headed'])).toBe(
      'npx @humanjs/cli check https://example.com --headless',
    );
  });

  it('quotes what a shell would otherwise take apart', () => {
    expect(headlessCommand(['check', 'https://example.com/search?q=a&page=2'])).toBe(
      "npx @humanjs/cli check 'https://example.com/search?q=a&page=2' --headless",
    );
    expect(headlessCommand(['run', "it's a flow.ts"])).toBe(
      "npx @humanjs/cli run 'it'\\''s a flow.ts' --headless",
    );
  });
});

describe('noDisplayMessage', () => {
  it('says what is wrong and ends on the command that works', () => {
    const message = noDisplayMessage(['demo', 'https://example.com']);
    expect(message).toContain('no display');
    expect(message).toContain('record the tour, so there is something to watch');
    expect(
      message.endsWith('npx @humanjs/cli demo https://example.com --headless --record tour.gif'),
    ).toBe(true);
  });

  it('does not talk about recording to a command that never needed a window', () => {
    const message = noDisplayMessage(['check', 'https://example.com']);
    expect(message).toContain('Run it headless instead:');
    expect(message).not.toContain('record');
  });
});

describe('autoInstallAllowed', () => {
  it('is on unless switched off', () => {
    expect(autoInstallAllowed({})).toBe(true);
    expect(autoInstallAllowed({ HUMANJS_AUTO_INSTALL: 'true' })).toBe(true);
    expect(autoInstallAllowed({ HUMANJS_AUTO_INSTALL: '' })).toBe(true);
  });

  it.each(['false', 'FALSE', '0', 'no', 'off', ' false '])('reads %j as off', (value) => {
    expect(autoInstallAllowed({ HUMANJS_AUTO_INSTALL: value })).toBe(false);
  });
});

/** A machine with a display and a working download, unless told otherwise. */
function makeHost(overrides: Partial<Host> = {}): Host & { readonly said: string[] } {
  const said: string[] = [];
  return {
    platform: 'darwin',
    env: {},
    argv: ['demo', 'https://example.com'],
    manualInstall: () => 'npx playwright@9.9.9 install chromium',
    manualInstallLibraries: () => 'sudo npx playwright@9.9.9 install-deps chromium',
    download: vi.fn(async () => {}),
    say: (line) => {
      said.push(line);
    },
    said,
    ...overrides,
  };
}

/** Fails with `error` until `download` has run, then succeeds. */
function opensOnceInstalled(host: Host, error: Error): () => Promise<string> {
  return async () => {
    if (vi.mocked(host.download).mock.calls.length === 0) throw error;
    return 'browser';
  };
}

/** Awaits a rejection and hands back what was thrown. */
async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('opening', () => {
  it('passes a browser that opens straight through, without a word', async () => {
    const host = makeHost();
    await expect(opening(async () => 'browser', { headless: false }, host)).resolves.toBe(
      'browser',
    );
    expect(host.download).not.toHaveBeenCalled();
    expect(host.said).toEqual([]);
  });

  it('downloads a missing browser once, says so, and tries again', async () => {
    const host = makeHost();
    const open = vi.fn(opensOnceInstalled(host, new Error(MISSING_BROWSER)));

    await expect(opening(open, { headless: true }, host)).resolves.toBe('browser');

    expect(host.download).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(2);
    expect(host.said[0]).toContain('this happens once');
  });

  it('does not download for a failure that is not a missing browser', async () => {
    const host = makeHost();
    const original = new Error(MISSING_CHANNEL);

    // The very same error object: nothing reworded, nothing wrapped.
    expect(await failure(opening(() => Promise.reject(original), { headless: true }, host))).toBe(
      original,
    );
    expect(host.download).not.toHaveBeenCalled();
    expect(host.said).toEqual([]);
  });

  it('refuses to download when auto-install is switched off, and says how to', async () => {
    const host = makeHost({ env: { HUMANJS_AUTO_INSTALL: 'false' } });
    const error = await failure(
      opening(() => Promise.reject(new Error(MISSING_BROWSER)), { headless: true }, host),
    );

    expect(error).toBeInstanceOf(SetupError);
    expect((error as Error).message).toContain('HUMANJS_AUTO_INSTALL');
    expect((error as Error).message.endsWith('npx playwright@9.9.9 install chromium')).toBe(true);
    expect(host.download).not.toHaveBeenCalled();
  });

  it('ends a failed download on the command to run by hand', async () => {
    const host = makeHost({
      download: vi.fn(async () => {
        throw new Error('playwright install exited with code 1');
      }),
    });
    const open = vi.fn(() => Promise.reject(new Error(MISSING_BROWSER)));
    const error = await failure(opening(open, { headless: true }, host));

    expect(error).toBeInstanceOf(SetupError);
    expect((error as Error).message).toContain('playwright install exited with code 1');
    expect((error as Error).message.endsWith('npx playwright@9.9.9 install chromium')).toBe(true);
    // No second attempt against a browser that is known not to be there.
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('stops after one download if the browser is still missing', async () => {
    const host = makeHost();
    const open = vi.fn(() => Promise.reject(new Error(MISSING_BROWSER)));
    const error = await failure(opening(open, { headless: true }, host));

    expect(error).toBeInstanceOf(SetupError);
    expect((error as Error).message).toContain('still cannot find it');
    expect(host.download).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('reports an unrelated failure after the download as itself', async () => {
    const host = makeHost();
    const unrelated = new Error('browserType.launch: Timeout 180000ms exceeded.');
    const open = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error(MISSING_BROWSER))
      .mockRejectedValueOnce(unrelated);

    expect(await failure(opening(open, { headless: true }, host))).toBe(unrelated);
  });

  it('names the library Chromium could not load, and how to install it', async () => {
    const host = makeHost();
    const error = await failure(
      opening(() => Promise.reject(new Error(UNLOADABLE)), { headless: true }, host),
    );

    expect(error).toBeInstanceOf(SetupError);
    expect((error as Error).message).toContain('libnspr4.so');
    expect(
      (error as Error).message.endsWith('sudo npx playwright@9.9.9 install-deps chromium'),
    ).toBe(true);
    expect(host.download).not.toHaveBeenCalled();
  });

  it('says the same when the libraries turn out missing right after the download', async () => {
    // The usual order on a bare Linux image: no browser, then a browser
    // that cannot start.
    const host = makeHost();
    const open = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error(MISSING_BROWSER))
      .mockRejectedValueOnce(new Error(UNLOADABLE));
    const error = await failure(opening(open, { headless: true }, host));

    expect(error).toBeInstanceOf(SetupError);
    expect((error as Error).message).toContain('install-deps chromium');
    expect(host.download).toHaveBeenCalledTimes(1);
  });

  it('never retries once the caller has started using the browser', async () => {
    // A flow that fails with the same words — its own script launching a
    // browser that is not installed, say. Downloading Chromium and running
    // the flow a second time would repeat everything it had already done.
    const host = makeHost();
    const fromTheFlow = new Error(MISSING_BROWSER);
    let entered = false;
    const open = vi.fn(async () => {
      entered = true;
      throw fromTheFlow;
    });

    const error = await failure(
      opening(open, { headless: true, stillOpening: () => !entered }, host),
    );

    expect(error).toBe(fromTheFlow);
    expect(host.download).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
  });

  describe('with no display', () => {
    const linux = { platform: 'linux', env: {} } as const;

    it('stops before launching anything, with the command that works', async () => {
      const host = makeHost(linux);
      const open = vi.fn(async () => 'browser');
      const error = await failure(opening(open, { headless: false }, host));

      expect(error).toBeInstanceOf(SetupError);
      expect((error as Error).message).toContain('no display');
      expect((error as Error).message).toContain('--headless --record tour.gif');
      expect(open).not.toHaveBeenCalled();
    });

    it('never switches to headless on its own', async () => {
      // The run that "succeeds" having shown nothing is the outcome this
      // exists to prevent.
      const host = makeHost(linux);
      await expect(opening(async () => 'browser', { headless: false }, host)).rejects.toThrow(
        SetupError,
      );
    });

    it('lets a headless run through untouched', async () => {
      const host = makeHost(linux);
      await expect(opening(async () => 'browser', { headless: true }, host)).resolves.toBe(
        'browser',
      );
    });

    it('still downloads a missing browser for a headless run', async () => {
      const host = makeHost(linux);
      const open = opensOnceInstalled(host, new Error(MISSING_BROWSER));
      await expect(opening(open, { headless: true }, host)).resolves.toBe('browser');
      expect(host.download).toHaveBeenCalledTimes(1);
    });

    it('recognises a display that is named but not there, from the launch itself', async () => {
      const host = makeHost({ platform: 'linux', env: { DISPLAY: ':99' } });
      const error = await failure(
        opening(() => Promise.reject(new Error(NO_DISPLAY)), { headless: false }, host),
      );

      expect(error).toBeInstanceOf(SetupError);
      expect((error as Error).message).toContain('no display');
      expect(host.download).not.toHaveBeenCalled();
    });

    it('does not offer --headless to a run that already is', async () => {
      const host = makeHost({ platform: 'linux', env: { DISPLAY: ':99' } });
      const original = new Error(NO_DISPLAY);
      expect(await failure(opening(() => Promise.reject(original), { headless: true }, host))).toBe(
        original,
      );
    });
  });
});

describe('launchingPlaywright', () => {
  it('is the one the library opens the browser with, when this package has another', async () => {
    // What npm makes of a project with an older Playwright: the library, which
    // takes any, shares it, and this package gets a newer one of its own.
    const root = await realpath(await mkdtemp(join(tmpdir(), 'humanjs-two-playwrights-')));
    const install = async (path: string, manifest: object): Promise<void> => {
      await mkdir(join(root, 'node_modules', path), { recursive: true });
      await writeFile(join(root, 'node_modules', path, 'package.json'), JSON.stringify(manifest));
      await writeFile(join(root, 'node_modules', path, 'index.js'), '');
    };
    const playwright = (version: string) => ({ version, bin: { playwright: 'cli.js' } });
    try {
      await install('playwright', playwright('1.55.0'));
      await install('@humanjs/playwright', { main: 'index.js' });
      await install('@humanjs/cli', { main: 'index.js' });
      await install('@humanjs/cli/node_modules/playwright', playwright('1.66.1'));

      const from = join(root, 'node_modules', '@humanjs', 'cli', 'index.js');
      expect(launchingPlaywright(pathToFileURL(from).href)).toEqual({
        version: '1.55.0',
        cli: join(root, 'node_modules', 'playwright', 'cli.js'),
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
