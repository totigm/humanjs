import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { record } from './index';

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

  /** A Chromium somebody else is running, reachable over CDP. */
  async function borrowedBrowser(): Promise<{ cdpUrl: string; quit: () => Promise<void> }> {
    const child = spawn(
      chromium.executablePath(),
      [
        '--headless=new',
        '--remote-debugging-port=0',
        '--no-first-run',
        '--no-sandbox',
        `--user-data-dir=${join(dir, 'profile')}`,
        'data:text/html,<title>theirs</title>',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    const cdpUrl = await new Promise<string>((resolve, reject) => {
      let log = '';
      child.stderr.on('data', (chunk: Buffer) => {
        log += chunk.toString();
        const port = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(log)?.[1];
        if (port) resolve(`http://127.0.0.1:${port}`);
      });
      child.on('error', reject);
      child.on('exit', () => reject(new Error(`chromium ended early:\n${log}`)));
    });
    return {
      cdpUrl,
      quit: async () => {
        const gone = once(child, 'exit');
        child.kill();
        await gone;
      },
    };
  }

  it('disconnects from a borrowed browser and leaves it as it was', async () => {
    const { cdpUrl, quit } = await borrowedBrowser();
    try {
      const connect = chromium.connectOverCDP.bind(chromium);
      let connection: Browser | undefined;
      vi.spyOn(chromium, 'connectOverCDP').mockImplementation(async (url: unknown) => {
        connection = await connect(url as string);
        return connection;
      });

      const overlay = '[data-humanjs-cursor], [data-humanjs-touch]';
      await record({ cdpUrl, speed: 'instant' }, async (_human, page) => {
        expect(await page.title()).toBe('theirs');
        expect(await page.locator(overlay).count()).toBe(2);
      });

      // Ours to give up: an open connection keeps the caller's process alive.
      expect(connection?.isConnected()).toBe(false);
      // Theirs to keep: same process, same tab.
      const tabs = (await (await fetch(`${cdpUrl}/json/list`)).json()) as { title: string }[];
      expect(tabs.map((tab) => tab.title)).toContain('theirs');
      // Without our cursor in it, or the ring it draws around a click.
      const again = await connect(cdpUrl);
      const page = again.contexts()[0]?.pages()[0];
      await page?.mouse.click(40, 40);
      expect(await page?.locator('body *').count()).toBe(0);
      await again.close();
    } finally {
      await quit();
    }
  });
});
