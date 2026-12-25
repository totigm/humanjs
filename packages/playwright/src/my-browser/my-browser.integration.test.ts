import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPersonsBrowser, type PersonsBrowser, type PersonsTab } from '@humanjs/testing';
import { type CDPSession, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createHuman } from '../index';
import type { Machine } from './browsers';
import {
  connectToMyBrowser,
  type MyBrowser,
  type MyBrowserOptions,
  openInMyBrowser,
} from './index';
import { OurTargets, OurWindow } from './transport';

/**
 * What HumanJS does in a browser that has somebody else's tabs in it, and what
 * it leaves behind. "The person" is a Chromium with a temporary home folder,
 * and what they would see is asked over a connection that is not Playwright's.
 */

// The browser of whoever runs the tests is never looked for: without a machine
// to look in, looking fails.
const place = vi.hoisted(() => ({ machine: null as Machine | null }));
vi.mock('./find', async (original) => {
  const find = await original<typeof import('./find')>();
  return {
    ...find,
    findOpenBrowsers: () => {
      if (!place.machine) throw new Error('No machine to look in.');
      return find.findOpenBrowsers(place.machine);
    },
  };
});
const lookIn = ({ home }: PersonsBrowser) => {
  place.machine = { platform: process.platform, home, env: {} };
};

const { version } = createRequire(import.meta.url)('playwright/package.json') as {
  version: string;
};
const [major = 0, minor = 0] = version.split('.').map(Number);
const works = major > 1 || minor >= 61;

const CONNECTING_PROCESS = join(
  dirname(fileURLToPath(import.meta.url)),
  'connecting.subprocess.ts',
);

/** For a page to go elsewhere as soon as it is there, as those for signing in do. */
const MOVES_ON = `<script>
  if (location.pathname === '/moves-on') location.href = '/moved-on';
</script>`;

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

it.skipIf(works)('refuses this version of Playwright', async () => {
  await expect(connectToMyBrowser({ cdpUrl: 'http://127.0.0.1:9' })).rejects.toThrow(
    `Using your own browser needs Playwright 1.61 or later; this project has ${version}.`,
  );
});

describe.skipIf(!works)('my browser (integration)', () => {
  let server: Server;
  let site: string;
  let person: PersonsBrowser;
  let first: PersonsTab;
  let second: PersonsTab;
  let before: Awaited<ReturnType<PersonsBrowser['tabs']>>;
  let mine: MyBrowser | undefined;
  /** What the person was asked to do. */
  let lines: string[];

  beforeAll(async () => {
    server = createServer(async (request, response) => {
      if (request.url === '/slow') await wait(1000);
      const isScript = request.url === '/worker.js';
      response
        .setHeader('content-type', isScript ? 'text/javascript' : 'text/html')
        .end(isScript ? '' : `<title>${request.url}</title><body>${request.url}${MOVES_ON}`);
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    person = await openPersonsBrowser(chromium.executablePath(), ['--force-dark-mode']);
    first = await person.openTab(`${site}/first`);
    second = await person.openTab(`${site}/second`);
  });

  afterAll(async () => {
    await person?.quit();
    server?.closeAllConnections();
    await new Promise((done) => server.close(done));
  });

  /** The person's tabs. Ours too while there are any. */
  const theirTabs = async () => (await person.tabs()).sort((a, b) => a.id.localeCompare(b.id));

  beforeEach(async () => {
    lines = [];
    before = await theirTabs();
  });

  afterEach(async () => {
    place.machine = null;
    await mine?.disconnect();
    mine = undefined;
    // Whatever a test did, the person has their tabs and nothing else.
    expect(await theirTabs()).toEqual(before);
  });

  const connect = async (options: MyBrowserOptions = { cdpUrl: person.cdpUrl }) => {
    mine = await connectToMyBrowser({ onWaiting: (line) => lines.push(line), ...options });
    return mine;
  };

  const windowOf = async (session: CDPSession, targetId: string) =>
    (await session.send('Browser.getWindowForTarget', { targetId })).windowId;

  const targetOf = async (page: Page) => {
    const session = await page.context().newCDPSession(page);
    const { targetInfo } = await session.send('Target.getTargetInfo');
    await session.detach();
    return targetInfo.targetId;
  };

  const cursorsIn = (tab: PersonsTab) =>
    tab.evaluate('document.querySelectorAll("[data-humanjs-cursor]").length');

  /** Opens the site in a page of ours, with this in it. */
  const show = async (page: Page, body: string) => {
    await page.goto(`${site}/ours`);
    await page.evaluate((html) => {
      document.body.innerHTML = html;
    }, body);
  };

  const popupOf = async (page: Page, path: string) => {
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      page.evaluate((url) => {
        window.open(url);
      }, path),
    ]);
    return popup;
  };

  it('opens a window of its own and leaves nothing behind', async () => {
    lookIn(person);
    const ours = await openInMyBrowser({ browser: 'chromium', onWaiting: () => undefined });
    expect(ours.name).toBe('Chromium');
    await ours.page.goto(`${site}/ours`);

    const session = await ours.page.context().browser()?.newBrowserCDPSession();
    if (!session) throw new Error('not connected');
    expect(await windowOf(session, await targetOf(ours.page))).not.toBe(
      await windowOf(session, first.id),
    );
    expect(await theirTabs()).toHaveLength(before.length + 1);

    await ours.close();
    await ours.close();
    expect(await theirTabs()).toEqual(before);
    expect(ours.page.context().browser()?.isConnected()).toBe(false);
    expect(await first.evaluate('document.title')).toBe('/first');
  });

  describe('beside a tab that already shows a dialog', () => {
    it('connects without waiting for it, and leaves every dialog to the person', async () => {
      const stuck = await first.ask('Delete it?');
      const connecting = connect({ cdpUrl: person.cdpUrl, timeoutMs: 10_000 });
      const question = await second.ask('Send it?');
      const { page } = await (await connecting).openWindow();
      await page.goto(`${site}/ours`);
      await mine?.disconnect();

      await wait(500);
      expect(await question.accept()).toBe(true);
      expect(await stuck.accept()).toBe(true);
    });

    it('leaves a page with something unsaved where it is', async () => {
      const unsaved = await person.openTab(`${site}/unsaved`);
      const stuck = await first.ask('Delete it?');
      const connecting = connect({ cdpUrl: person.cdpUrl, timeoutMs: 10_000 });
      const leaving = await unsaved.leaveUnsaved(`${site}/elsewhere`);
      const { page } = await (await connecting).openWindow();
      await page.goto(`${site}/ours`);
      await mine?.disconnect();

      await wait(500);
      await leaving.dismiss();
      expect(await unsaved.evaluate('document.title')).toBe('/unsaved');
      expect(await stuck.accept()).toBe(true);
      await person.closeTab(unsaved.id);
    });
  });

  it('leaves a dialog that opens in another tab while it works', async () => {
    const { openWindow } = await connect();
    const { page } = await openWindow();
    const question = await first.ask('Delete it?');
    await page.goto(`${site}/ours`);
    await wait(500);
    expect(await question.accept()).toBe(true);
  });

  it('gives Playwright its own pages, and never one of the person', async () => {
    const { openWindow, browser } = await connect();
    const [context] = browser.contexts();
    if (!context) throw new Error('no context');
    const seen: Page[] = [];
    context.on('page', (page) => seen.push(page));
    expect(context.pages()).toEqual([]);

    const { page, close } = await openWindow();
    await page.goto(`${site}/ours`);
    const popup = await popupOf(page, '/popup');

    const theirs = await person.openTab(`${site}/later`);
    // Of a site that is open in both, which share its service worker.
    await theirs.evaluate('navigator.serviceWorker.register("/worker.js").then(() => true)');
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await theirs.evaluate('location.reload()');
    await expect.poll(() => theirs.evaluate('document.readyState')).toBe('complete');

    expect(context.pages()).toEqual([page, popup]);
    expect(seen).toEqual([page, popup]);
    expect(context.serviceWorkers()).toEqual([]);

    await close();
    expect(context.pages()).toEqual([]);
    await person.closeTab(theirs.id);
    expect(seen).toHaveLength(2);
  });

  it('lets a script look for targets on a session of its own, which Playwright does not hear of', async () => {
    const { openWindow, browser } = await connect();
    const { page } = await openWindow();
    const seen: Page[] = [];
    page.context().on('page', (one) => seen.push(one));

    /** What a session is told about, when it asks for these. */
    const lookFor = async (type: string) => {
      const session = await browser.newBrowserCDPSession();
      const found: { type: string; targetId: string }[] = [];
      session.on('Target.attachedToTarget', ({ targetInfo }) => found.push(targetInfo));
      await session.send('Target.setAutoAttach', {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true,
        filter: [{ type }],
      });
      return { session, found };
    };
    const tabs = await lookFor('tab');
    const pages = await lookFor('page');
    const theirs = await person.openTab(`${site}/later`);
    const ids = () => pages.found.map(({ targetId }) => targetId);
    await expect.poll(ids).toEqual(expect.arrayContaining([first.id, theirs.id]));
    await expect.poll(() => tabs.found.length).toBeGreaterThan(before.length);
    expect(new Set(tabs.found.map(({ type }) => type))).toEqual(new Set(['tab']));
    expect(new Set(pages.found.map(({ type }) => type))).toEqual(new Set(['page']));

    expect(page.context().pages()).toEqual([page]);
    expect(seen).toEqual([]);
    for (const { session } of [tabs, pages]) await session.detach();
    await mine?.disconnect();
    expect(await theirs.evaluate('document.title')).toBe('/later');
    await person.closeTab(theirs.id);
  });

  it('leaves empty tabs alone that the person opens at the same moment', async () => {
    const { openWindow, browser } = await connect();
    for (let round = 0; round < 5; round++) {
      const opening = [1, 2, 3, 4].map(() => person.openTab('about:blank'));
      const ours = await openWindow();
      const theirs = await Promise.all(opening);
      expect(browser.contexts()[0]?.pages()).toEqual([ours.page]);
      for (const tab of theirs) expect(await cursorsIn(tab)).toBe(0);

      await ours.close();
      const left = (await theirTabs()).map(({ id }) => id);
      expect(left).toEqual(expect.arrayContaining(theirs.map(({ id }) => id)));
      for (const { id } of theirs) await person.closeTab(id);
    }
  });

  it('answers a dialog in its own window as Playwright always does', async () => {
    const { page } = await (await connect()).openWindow();
    const ask = (one: Page) => one.evaluate(() => confirm('Sure?'));
    expect(await ask(page)).toBe(false);
    page.once('dialog', (dialog) => dialog.accept());
    expect(await ask(page)).toBe(true);

    await page.goto(`${site}/ours`);
    // Several, because Playwright loses some when it gets messages in a bunch.
    for (let round = 0; round < 6; round++) {
      const popup = await popupOf(page, '/popup');
      await popup.waitForURL(`${site}/popup`);
      expect(await ask(popup)).toBe(false);
    }
  });

  it('leaves dark mode and the clock of other tabs alone', async () => {
    const isDark = 'matchMedia("(prefers-color-scheme: dark)").matches';
    const now = async () => Number(await first.evaluate('Date.now()'));
    expect(await first.evaluate(isDark)).toBe(true);

    const { page } = await (await connect()).openWindow();
    await page.goto(`${site}/ours`);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(1000);
    expect(await page.evaluate(() => Date.now())).toBe(1000);

    expect(await first.evaluate(isDark)).toBe(true);
    const then = await now();
    expect(Math.abs(Date.now() - then)).toBeLessThan(10_000);
    await wait(100);
    expect(await now()).toBeGreaterThan(then);
  });

  it('shows the cursor in its window and in no other tab', async () => {
    const { page } = await (await connect()).openWindow();
    await page.goto(`${site}/ours`);
    await expect.poll(() => page.locator('[data-humanjs-cursor]').count()).toBe(1);
    const popup = await popupOf(page, '/popup');
    await expect.poll(() => popup.locator('[data-humanjs-cursor]').count()).toBe(1);

    const theirs = await person.openTab(`${site}/later`);
    for (const tab of [first, second, theirs]) {
      await tab.evaluate('location.reload()');
      await expect.poll(() => tab.evaluate('document.readyState')).toBe('complete');
      expect(await cursorsIn(tab)).toBe(0);
    }
    await person.closeTab(theirs.id);
  });

  it('shows no cursor when it is asked not to', async () => {
    const { page } = await (await connect({ cdpUrl: person.cdpUrl, cursor: false })).openWindow();
    await page.goto(`${site}/ours`);
    await wait(300);
    expect(await page.locator('[data-humanjs-cursor]').count()).toBe(0);
  });

  it('closes the tabs its page opened, and not one that was moved in', async () => {
    const { openWindow, browser } = await connect();
    const ours = await openWindow();
    const session = await browser.newBrowserCDPSession();
    const ourTarget = await targetOf(ours.page);

    // A tab nobody of ours opened, in our window.
    await session.send('Target.activateTarget', { targetId: ourTarget });
    const { targetId: moved } = await session.send('Target.createTarget', { url: `${site}/moved` });
    expect(await windowOf(session, moved)).toBe(await windowOf(session, ourTarget));

    await show(
      ours.page,
      `<a id="link" target="_blank" href="${site}/link">link</a>
       <button id="script" onclick="window.open('${site}/script')">script</button>`,
    );
    for (const id of ['link', 'script']) {
      const opened = ours.page.waitForEvent('popup');
      // By hand and not only by script: the tab it opens covers this one, which
      // has to go on drawing for the next click to happen.
      await ours.page.locator(`#${id}`).click({ timeout: 10_000 });
      await (await opened).waitForURL(`${site}/${id}`);
    }
    expect(await theirTabs()).toHaveLength(before.length + 4);

    await ours.close();
    const left = await theirTabs();
    expect(left.map(({ url }) => url).sort()).toEqual(
      [...before.map(({ url }) => url), `${site}/moved`].sort(),
    );
    await person.closeTab(moved);
  });

  it.each<[string, (page: Page) => Promise<unknown>]>([
    ['by itself', (page) => popupOf(page, '/popup')],
    [
      'after a click',
      (page) => Promise.all([page.waitForEvent('popup'), page.click('a', { timeout: 5000 })]),
    ],
    [
      'and was brought to the front',
      async (page) => (await popupOf(page, '/popup')).bringToFront(),
    ],
  ])(
    'works on a page that is behind a tab it opened %s',
    async (_, openTab) => {
      const { openWindow } = await connect();
      const { page } = await openWindow();
      await show(page, '<a href="/popup" target="_blank">open</a><input><button>Go</button>');
      await openTab(page);
      const human = await createHuman(page, { speed: 'fast' });
      page.setDefaultTimeout(5000);

      /** What came of it, for all of them to be in the message when one is stuck. */
      const ends = (action: Promise<unknown>) =>
        Promise.race([
          action.then(
            () => 'done',
            (error: Error) => error.message.split('\n')[0],
          ),
          wait(8000).then(() => 'stuck'),
        ]);
      const result = {
        frame: await ends(page.evaluate(() => new Promise((next) => requestAnimationFrame(next)))),
        move: await ends(human.move({ x: 200, y: 200 })),
        type: await ends(human.type('input', 'hello')),
        click: await ends(human.click('button')),
        screenshot: await ends(human.screenshot()),
        value: await page.locator('input').inputValue(),
      };
      expect(result).toEqual({
        frame: 'done',
        move: 'done',
        type: 'done',
        click: 'done',
        screenshot: 'done',
        value: 'hello',
      });
    },
    90_000,
  );

  it('goes on drawing tabs that moved on while they opened', async () => {
    const { openWindow } = await connect();
    const { page } = await openWindow();
    await page.goto(`${site}/ours`);
    const tabs = [page];
    // Each of them covers the one before. It does not happen to every one.
    for (let tab = 0; tab < 10; tab++) tabs.push(await popupOf(page, '/moves-on'));
    await Promise.all(tabs.slice(1).map((tab) => tab.waitForURL(`${site}/moved-on`)));
    await wait(2000); // For the browser to begin to draw less.

    const drawn = await Promise.all(
      tabs.map((tab) =>
        tab.evaluate(
          `new Promise((done) => {
            let frames = 0;
            requestAnimationFrame(function next() { frames++; requestAnimationFrame(next); });
            setTimeout(() => done(frames), 3000);
          })`,
        ),
      ),
    );
    // Once a second is 3 or 4.
    expect(drawn.map((frames) => Number(frames) > 10)).toEqual(tabs.map(() => true));
  });

  it('closes a tab whose opener is gone', async () => {
    const ours = await (await connect()).openWindow();
    await ours.page.goto(`${site}/ours`);
    const popup = await popupOf(ours.page, '/popup');
    await popup.waitForURL(`${site}/popup`);
    // It opens the next one and leaves, so that Playwright may not know who
    // opened that one by the time it tells about it.
    const next = ours.page.context().waitForEvent('page');
    await popup
      .evaluate(() => {
        window.open('/slow', '', 'noopener');
        window.close();
      })
      .catch(() => undefined);
    const page = await next;
    await page.waitForURL(`${site}/slow`);
    // It is ours in every way, not only when it is time to close it.
    await expect.poll(() => page.locator('[data-humanjs-cursor]').count()).toBe(1);

    await ours.close();
    expect(await theirTabs()).toEqual(before);
  });

  it('closes a tab that opens while it is closing', async () => {
    const { openWindow } = await connect();
    for (let round = 0; round < 6; round++) {
      const ours = await openWindow();
      await ours.page.goto(`${site}/ours`);
      ours.page
        .evaluate(() => {
          window.open('/late');
        })
        .catch(() => undefined);
      if (round % 2 === 1) await wait(round * 5);
      await ours.close();
      await wait(300);
      expect(await theirTabs()).toEqual(before);
    }
  });

  it('closes a page that never stops running, and one that shows a dialog', async () => {
    const { openWindow } = await connect();
    const busy = await openWindow();
    const asking = await openWindow();
    busy.page
      .evaluate(() => {
        while (true);
      })
      .catch(() => undefined);
    asking.page.on('dialog', () => undefined); // It stays on the screen.
    asking.page.evaluate(() => confirm('Sure?')).catch(() => undefined);
    await asking.page.waitForEvent('dialog');

    await Promise.all([busy.close(), asking.close()]);
    expect(await theirTabs()).toEqual(before);
  });

  it('can open a second window over the same connection', async () => {
    const { openWindow } = await connect();
    const [one, two] = await Promise.all([openWindow(), openWindow()]);
    expect(one.page).not.toBe(two.page);
    await two.page.goto(`${site}/two`);

    await one.close();
    expect(await two.page.title()).toBe('/two');
    await two.close();
    expect(await theirTabs()).toEqual(before);

    const three = await openWindow();
    await three.page.goto(`${site}/three`);
    expect(await three.page.title()).toBe('/three');
  });

  it('gives a page that Playwright opens a window of ours, and closes it when it goes', async () => {
    const { openWindow, browser, disconnect } = await connect();
    const { page } = await openWindow();
    const another = await page.context().newPage();
    await another.goto(`${site}/another`);
    expect(await another.title()).toBe('/another');

    const session = await browser.newBrowserCDPSession();
    const windows = await Promise.all(
      [first.id, await targetOf(page), await targetOf(another)].map((id) => windowOf(session, id)),
    );
    expect(new Set(windows).size).toBe(3);

    await disconnect();
    expect(await theirTabs()).toEqual(before);
  });

  it('opens another window after the person closed ours', async () => {
    const { openWindow } = await connect();
    const ours = await openWindow();
    await person.closeTab(await targetOf(ours.page));
    await expect.poll(() => ours.page.isClosed()).toBe(true);

    await ours.close();
    const { page } = await openWindow();
    await page.goto(`${site}/again`);
    expect(await page.title()).toBe('/again');
  });

  it('closes a window that was still opening when it was told to leave', async () => {
    const { openWindow, disconnect } = await connect();
    const opening = openWindow().catch(() => undefined);
    await disconnect();
    await opening;
    expect(await theirTabs()).toEqual(before);
  });

  it('opens nothing after it disconnected', async () => {
    const { openWindow, disconnect } = await connect();
    await Promise.all([disconnect(), disconnect()]);
    await disconnect();
    await expect(openWindow()).rejects.toThrow('HumanJS disconnected from the browser.');
  });

  /** The ways to end that Playwright has, which most scripts use. */
  const PLAYWRIGHTS_OWN: [string, (page: Page) => Promise<void> | undefined][] = [
    ['browser.close()', (page) => page.context().browser()?.close()],
    ['page.context().close()', (page) => page.context().close()],
  ];

  it.each(PLAYWRIGHTS_OWN)('closes every window of its own on %s', async (_, leave) => {
    const { openWindow, browser, disconnect } = await connect();
    const ours = await openWindow();
    await ours.page.goto(`${site}/ours`);
    await popupOf(ours.page, '/popup');
    const other = await openWindow();
    const opening = openWindow().catch(() => undefined);

    await leave(ours.page);
    expect(await theirTabs()).toEqual(before);
    expect(browser.isConnected()).toBe(false);
    expect(await first.evaluate('document.title')).toBe('/first');

    // Whoever also calls ours, in a `finally`, does not hear of an error.
    await opening;
    await Promise.all([ours.close(), other.close()]);
    await disconnect();
    await expect(openWindow()).rejects.toThrow('HumanJS disconnected from the browser.');
  });

  it('closes a window that the browser gave an id for and never told about', async () => {
    const { webSocketDebuggerUrl } = (await (
      await fetch(`${person.cdpUrl}/json/version`)
    ).json()) as { webSocketDebuggerUrl: string };
    const socket = new WebSocket(webSocketDebuggerUrl);
    await once(socket, 'open');
    // Without Playwright nobody asks the browser to tell about its tabs.
    const targets = new OurTargets(socket);
    await targets.open(new OurWindow());
    expect(await theirTabs()).toHaveLength(before.length + 1);

    await targets.close();
    await expect.poll(theirTabs).toEqual(before);
  });

  it('ends within a limit in a browser that hangs, whichever way it is told to', async () => {
    const stuck = await openPersonsBrowser(chromium.executablePath());
    try {
      const known = await stuck.tabs();
      const endings = [
        ...PLAYWRIGHTS_OWN,
        ['disconnect()', (_: Page, { disconnect }: MyBrowser) => disconnect()] as const,
      ];
      const running = await Promise.all(
        endings.map(async ([, leave]) => {
          const connection = await connectToMyBrowser({ cdpUrl: stuck.cdpUrl });
          const ours = await connection.openWindow();
          return { ours, leave: () => leave(ours.page, connection) };
        }),
      );
      expect(await stuck.tabs()).toHaveLength(known.length + endings.length);

      stuck.hang();
      const start = performance.now();
      await Promise.all(running.map(({ leave }) => leave()));
      const took = performance.now() - start;
      // Ten seconds for the windows and one for the connection. Not twice that.
      expect(took).toBeGreaterThan(9000);
      expect(took).toBeLessThan(18_000);
      await Promise.all(running.map(({ ours }) => ours.close()));
      expect(performance.now() - start - took).toBeLessThan(5000);

      // What it was asked for, it does now. The person's tab stays.
      stuck.recover();
      await expect.poll(() => stuck.tabs()).toEqual(known);
    } finally {
      stuck.recover();
      await stuck.quit();
    }
  });

  describe('when the person quits', () => {
    let quitter: PersonsBrowser;
    beforeEach(async () => {
      quitter = await openPersonsBrowser(chromium.executablePath());
    });
    afterEach(() => quitter?.quit());

    it('says so, and lets go of what is left', async () => {
      const { openWindow, disconnect, browser } = await connect({ cdpUrl: quitter.cdpUrl });
      const ours = await openWindow();
      const opening = openWindow().catch(() => undefined);
      await quitter.quit();
      await opening;
      await expect.poll(() => browser.isConnected()).toBe(false);

      await expect(openWindow()).rejects.toThrow('HumanJS is no longer connected to the browser');
      await ours.close();
      await disconnect();
      await disconnect();
    });

    it('says so instead of asking for permission, and lets the process end', async () => {
      quitter.hang();
      const { home, env } = quitter;
      const child = spawn(process.execPath, ['--import', 'tsx', CONNECTING_PROCESS, home], {
        env: { ...process.env, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      const collect = (chunk: Buffer) => {
        output += chunk.toString();
      };
      child.stdout.on('data', collect);
      child.stderr.on('data', collect);
      const ended = new Promise((done) => child.on('close', done));

      try {
        await expect
          .poll(() => output)
          .toContain('Chromium is asking for permission: choose Allow.');
        await quitter.quit();
        const isOver = await Promise.race([ended.then(() => true), wait(10_000)]);
        expect(output).toContain('Chromium was closed. Open it and try again.\n');
        expect(isOver).toBe(true);
      } finally {
        child.kill();
      }
    });
  });
});
