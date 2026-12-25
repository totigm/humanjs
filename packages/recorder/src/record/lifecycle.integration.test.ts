import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPersonsBrowser, type PersonsBrowser, type PersonsTab } from '@humanjs/testing';
import { type Browser, chromium } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type RecordOptions, record } from './index';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'recording.subprocess.ts');

/**
 * Who closes what. Mocks can say that `close()` was called; whether that ends
 * a browser, a connection or neither only shows on a real one.
 */
describe('record lifecycle (integration)', { timeout: 60_000 }, () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'humanjs-lifecycle-test-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    // Chromium can still be writing its profile for a moment after it exits.
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  /** Remembers the browser `record()` launches, so a test can ask about it. */
  function watchLaunch(): () => Browser {
    const launch = chromium.launch.bind(chromium);
    let launched: Browser | undefined;
    vi.spyOn(chromium, 'launch').mockImplementation(async (options) => {
      launched = await launch(options);
      return launched;
    });
    return () => {
      if (!launched) throw new Error('nothing was launched');
      return launched;
    };
  }

  it('leaves no browser behind when the context cannot be created', async () => {
    const browser = watchLaunch();
    await expect(
      record(
        { headless: true, context: { storageState: join(dir, 'missing.json') } },
        async () => undefined,
      ),
    ).rejects.toThrowError(/missing\.json/);
    expect(browser().isConnected()).toBe(false);
  });

  it('writes a timeline when the output is a .json, without capturing frames', async () => {
    const output = join(dir, 'flow.json');
    const rec = await record({ output, headless: true, speed: 'instant' }, async (human, page) => {
      await page.setContent('<button id="b">x</button>');
      await human.click('#b');
    });
    expect(rec.hasVideo).toBe(false);
    const saved = JSON.parse(await readFile(output, 'utf8'));
    expect(saved.events.map((event: { type: string }) => event.type)).toEqual(['click']);
  });

  it('loses no frame to the navigation it starts with, nor to closing at the end', async () => {
    const warn = vi.spyOn(console, 'warn');
    const server = createServer((_request, response) => {
      response.setHeader('content-type', 'text/html').end('<button id="b">x</button>');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    try {
      // Which shot the navigation hits is a matter of milliseconds, so several.
      for (let round = 0; round < 6; round++) {
        const speed = round % 2 === 0 ? 'instant' : 'fast';
        const output = join(dir, `${round}.gif`);
        await record({ output, headless: true, speed, quality: 'fast' }, async (human) => {
          await human.goto(url);
          await human.click('#b');
        });
        await record({ url, output, headless: true, speed, quality: 'fast' }, async (_, page) => {
          await page.close();
        });
      }
    } finally {
      server.closeAllConnections();
      server.close();
    }
    expect(warn.mock.calls).toEqual([]);
    // It starts twelve browsers, which can take ten seconds each on a busy machine.
  }, 240_000);
});

/**
 * Recording in a browser that somebody already has open, and what they notice
 * of it. "The person" is a Chromium with a temporary home folder.
 */
describe('record in an open browser (integration)', { timeout: 60_000 }, () => {
  const CURSORS = 'document.querySelectorAll("[data-humanjs-cursor], [data-humanjs-touch]").length';

  let person: PersonsBrowser;
  let theirs: PersonsTab;
  let dir: string;
  /** The person's tabs, when there are none of ours. */
  let before: Awaited<ReturnType<typeof tabs>>;

  const tabs = async () => (await person.tabs()).sort((a, b) => a.id.localeCompare(b.id));

  beforeAll(async () => {
    // Its name in the user agent tells it apart from a browser that was launched.
    person = await openPersonsBrowser(chromium.executablePath(), ['--user-agent=ThePersons']);
    // `myBrowser` looks for browsers in the home folder, which must never be
    // the one of whoever runs the tests. That is why the real one never comes
    // back to this process.
    Object.assign(process.env, person.env);
    if (homedir() !== person.home) throw new Error('This process still has the real home folder.');
    theirs = await person.openTab('data:text/html,<title>theirs</title><button>Theirs</button>');
  });
  afterAll(async () => {
    await person?.quit();
  });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'humanjs-open-browser-test-'));
    before = await tabs();
  });
  afterEach(async () => {
    // Whatever a test did, they have their tabs, and nothing of ours in them.
    expect(await tabs()).toEqual(before);
    expect(await theirs.evaluate(CURSORS)).toBe(0);
    await rm(dir, { recursive: true, force: true });
  });

  const SOURCES: [string, () => RecordOptions][] = [
    ['cdpUrl', () => ({ cdpUrl: person.cdpUrl })],
    ['myBrowser: true', () => ({ myBrowser: true })],
  ];

  it.each(SOURCES)('with %s, records a window of its own at its size', async (_, source) => {
    const output = join(dir, 'ours.gif');
    let size: number[] = [];
    await record(
      // A viewport is not for a window that somebody else sized.
      { ...source(), output, speed: 'instant', viewport: { width: 320, height: 240 } },
      async (human, page) => {
        await page.setContent('<button id="b">Ours</button>');
        await human.click('#b');
        // In screen pixels, which is what the picture is made of.
        size = await page.evaluate(() =>
          [innerWidth, innerHeight].map((side) => side * devicePixelRatio),
        );
        expect(page.context().pages()).toEqual([page]);
        expect(await page.evaluate(CURSORS)).toBe(2);
        expect(await theirs.evaluate(CURSORS)).toBe(0);
        expect(await tabs()).toHaveLength(before.length + 1);
      },
    );
    const gif = await readFile(output);
    const [width = 0, height = 0] = size;
    // Within a pixel, for rounding.
    expect(Math.abs(gif.readUInt16LE(6) - width)).toBeLessThanOrEqual(1);
    expect(Math.abs(gif.readUInt16LE(8) - height)).toBeLessThanOrEqual(1);
  });

  it('closes its window also when the callback throws', async () => {
    await expect(
      record({ myBrowser: true, output: join(dir, 'ours.gif') }, async (_human, page) => {
        await page.setContent('<p>ours</p>');
        throw new Error('boom');
      }),
    ).rejects.toThrowError('boom');
  });

  it('draws no cursor with cursor: false', async () => {
    await record({ cdpUrl: person.cdpUrl, cursor: false }, async (human, page) => {
      await page.setContent('<button id="b">Ours</button>');
      await human.click('#b');
      expect(await page.evaluate(CURSORS)).toBe(0);
    });
  });

  it.each(SOURCES)('with %s, lets a script end by itself', async (_, source) => {
    const output = join(dir, 'ours.gif');
    const { cdpUrl = '' } = source();
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', SCRIPT, person.home, output, cdpUrl],
      {
        env: { ...process.env, ...person.env },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let printed = '';
    child.stdout.on('data', (chunk: Buffer) => {
      printed += chunk.toString();
    });
    // A slow machine has warnings there, so it only explains a failure.
    let warned = '';
    child.stderr.on('data', (chunk: Buffer) => {
      warned += chunk.toString();
    });
    // Ends one that hangs, so that it fails here rather than by the clock.
    const deadline = setTimeout(() => child.kill('SIGKILL'), 45_000);
    const [code] = await once(child, 'close');
    clearTimeout(deadline);
    expect({ code, printed }, warned).toEqual({ code: 0, printed: 'ThePersons\n' });
    expect((await readFile(output)).subarray(0, 3).toString()).toBe('GIF');
  });
});
