import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHuman, type Human } from '../index';

/** Says where the document came from, and how often it was loaded. */
const page = (path: string) => `<title>${path}</title>
  <a href="/list">List</a> <button onclick="history.back()">Back</button>
  <script>
    let restored = false;
    addEventListener('pageshow', (event) => { restored = event.persisted; });
  </script>`;

describe.each([
  // As in the browser people use, and unlike in the ones Playwright starts.
  { memory: 'keeps pages in memory', ignoreDefaultArgs: ['--disable-back-forward-cache'] },
  { memory: 'loads every page again', ignoreDefaultArgs: [] },
])('in a browser that $memory (integration)', ({ memory, ignoreDefaultArgs }) => {
  const isKept = memory.startsWith('keeps');
  let browser: Browser;
  let server: Server;
  let site: string;
  let tab: Page;
  let human: Human;

  beforeAll(async () => {
    server = createServer((request, response) => {
      response.setHeader('content-type', 'text/html');
      // An image that takes its time, so that a load can be told from a commit.
      if (request.url === '/slow.png') setTimeout(() => response.end(), 400);
      else if (request.url === '/slow') response.end(`${page('/slow')}<img src="/slow.png">`);
      else response.end(page(request.url ?? ''));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // The lighter build that Playwright uses by default cannot keep pages.
    browser = await chromium.launch({ channel: 'chromium', ignoreDefaultArgs });
  });

  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  beforeEach(async () => {
    tab = await browser.newPage();
    tab.setDefaultTimeout(5000);
    human = await createHuman(tab, { speed: 'instant' });
    await human.goto(`${site}/list`);
    return () => tab.close();
  });

  const shown = () => tab.evaluate('[document.title, restored]');

  it('goes back and forward', async () => {
    await human.goto(`${site}/item`);

    await human.goBack();
    expect(await shown()).toEqual(['/list', isKept]);
    await human.goForward();
    expect(await shown()).toEqual(['/item', isKept]);
    await human.goBack({ waitUntil: 'domcontentloaded' });
    expect(await shown()).toEqual(['/list', isKept]);
  });

  it('waits for a page that the site itself went back to', async () => {
    await human.goto(`${site}/item`);

    await human.click('button');
    await human.waitForURL('**/list');
    await human.waitForLoadState();

    expect(await shown()).toEqual(['/list', isKept]);
  });

  it('returns at once when there is nowhere to go, even while the page loads', async () => {
    await tab.route('**/slow.png', () => {});
    await tab.goto(`${site}/slow`, { waitUntil: 'commit' });
    // Until the browser is done putting the new page in place, Chromium has no
    // history to give, and Playwright's own `goForward()` fails.
    await tab.waitForLoadState('domcontentloaded');
    expect(await tab.evaluate('document.readyState')).toBe('interactive');

    await human.goForward({ timeout: 1500 });

    expect(await tab.title()).toBe('/slow');
  });

  it('still waits for a page that has to load', async () => {
    await tab.evaluate(() => {
      location.href = '/slow';
    });

    await human.waitForURL('**/slow');

    expect(await tab.evaluate('document.readyState')).toBe('complete');
  });

  it('fails in time when the page never loads', async () => {
    await tab.route('**/slow.png', () => {});
    await tab.evaluate(() => {
      location.href = '/slow';
    });

    await expect(human.waitForURL('**/slow', { timeout: 600 })).rejects.toThrow(
      'page.waitForURL: Timeout 600ms',
    );
    await expect(human.waitForLoadState('load', { timeout: 300 })).rejects.toThrow(
      'page.waitForLoadState: Timeout 300ms',
    );
  });
});
