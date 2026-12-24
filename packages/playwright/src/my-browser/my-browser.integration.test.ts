import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { openPersonsBrowser, type PersonsBrowser, type PersonsTab } from '@humanjs/testing';
import { type CDPSession, chromium, type Dialog, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Machine } from './browsers';
import { connectToMyBrowser, type MyBrowser, openInMyBrowser } from './index';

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
const works = major > 1 || minor >= 60;

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

it.skipIf(works)('refuses this version of Playwright', async () => {
  await expect(connectToMyBrowser({ cdpUrl: 'http://127.0.0.1:9' })).rejects.toThrow(
    `Using your own browser needs Playwright 1.60 or later; this project has ${version}.`,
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

  beforeAll(async () => {
    server = createServer(async (request, response) => {
      if (request.url === '/slow') await wait(1000);
      response
        .setHeader('content-type', 'text/html')
        .end(`<title>${request.url}</title><body>${request.url}`);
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
    before = await theirTabs();
  });

  afterEach(async () => {
    place.machine = null;
    await mine?.disconnect();
    mine = undefined;
    // Whatever a test did, the person has their tabs and nothing else.
    expect(await theirTabs()).toEqual(before);
  });

  const connect = async (browser = person) => {
    mine = await connectToMyBrowser({ cdpUrl: browser.cdpUrl });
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

  /** Opens the site in a page of ours, with this in it. */
  const show = async (page: Page, body: string) => {
    await page.goto(`${site}/ours`);
    await page.evaluate((html) => {
      document.body.innerHTML = html;
    }, body);
  };

  it('opens a window of its own and leaves nothing behind', async () => {
    lookIn(person);
    const ours = await openInMyBrowser({ browser: 'chromium' });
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

  it('leaves a dialog in another tab for the person', async () => {
    const { openWindow } = await connect();
    await openWindow();
    const question = await first.ask('Delete it?');
    await wait(1000);
    expect(await question.accept()).toBe(true);
  });

  it('leaves a dialog in another tab when it goes', async () => {
    const { openWindow, disconnect } = await connect();
    await openWindow();
    const question = await first.ask('Delete it?');
    await disconnect();
    await wait(500);
    expect(await question.accept()).toBe(true);
  });

  it('dismisses a dialog in its own window, unless somebody listens', async () => {
    const { page } = await (await connect()).openWindow();
    const ask = () => page.evaluate(() => confirm('Sure?'));
    expect(await ask()).toBe(false);

    // Takes its time, as somebody who asks before answering would.
    const accept = async (dialog: Dialog) => {
      await wait(200);
      await dialog.accept();
    };
    page.once('dialog', accept);
    expect(await ask()).toBe(true);
    expect(await ask()).toBe(false);

    page.context().once('dialog', accept);
    expect(await ask()).toBe(true);
  });

  it('dismisses the dialog of a tab that its page opened', async () => {
    const { page } = await (await connect()).openWindow();
    await page.goto(`${site}/ours`);
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      page.evaluate(() => {
        window.open('/popup');
      }),
    ]);
    expect(await popup.evaluate(() => confirm('Sure?'))).toBe(false);
  });

  it('lets its page leave a form that is not sent', async () => {
    const { page } = await (await connect()).openWindow();
    await show(page, '<input id="field">');
    await page.evaluate(() => window.addEventListener('beforeunload', (e) => e.preventDefault()));
    await page.locator('#field').pressSequentially('x');
    await page.goto(`${site}/elsewhere`);
    expect(await page.title()).toBe('/elsewhere');
  });

  it('leaves dark mode and the clock of other tabs alone', async () => {
    const isDark = 'matchMedia("(prefers-color-scheme: dark)").matches';
    const now = async () => Number(await first.evaluate('Date.now()'));
    expect(await first.evaluate(isDark)).toBe(true);

    const { openWindow } = await connect();
    const { page } = await openWindow();
    await page.goto(`${site}/ours`);

    expect(await first.evaluate(isDark)).toBe(true);
    const then = await now();
    await wait(100);
    expect(await now()).toBeGreaterThan(then);
  });

  it('shows the cursor in its window and in no other tab', async () => {
    const { page } = await (await connect()).openWindow();
    await page.goto(`${site}/ours`);
    await expect.poll(() => page.locator('[data-humanjs-cursor]').count()).toBe(1);

    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      page.evaluate(() => {
        window.open('/popup');
      }),
    ]);
    await expect.poll(() => popup.locator('[data-humanjs-cursor]').count()).toBe(1);

    const theirs = await person.openTab(`${site}/later`);
    for (const tab of [first, second, theirs]) {
      await tab.evaluate('location.reload()');
      await expect.poll(() => tab.evaluate('document.readyState')).toBe('complete');
      expect(await tab.evaluate('document.querySelectorAll("[data-humanjs-cursor]").length')).toBe(
        0,
      );
    }
    await person.closeTab(theirs.id);
  });

  it('shows no cursor when it is asked not to', async () => {
    mine = await connectToMyBrowser({ cdpUrl: person.cdpUrl, cursor: false });
    const { page } = await mine.openWindow();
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

  it('closes a tab whose opener is gone', async () => {
    const ours = await (await connect()).openWindow();
    const context = ours.page.context();
    await ours.page.goto(`${site}/ours`);
    const [popup] = await Promise.all([
      ours.page.waitForEvent('popup'),
      ours.page.evaluate(() => {
        window.open('/popup');
      }),
    ]);
    await popup.waitForURL(`${site}/popup`);
    // It opens the next one and leaves. Playwright tells about a page once it
    // has loaded something, and by then it may not know who opened this one.
    const next = context.waitForEvent('page');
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
    expect(await page.evaluate(() => confirm('Sure?'))).toBe(false);

    await ours.close();
    expect(await theirTabs()).toEqual(before);
  });

  it('closes a tab that opens while it is closing', async () => {
    const { openWindow } = await connect();
    for (let round = 0; round < 5; round++) {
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

  it('leaves nothing open when opening fails halfway', async () => {
    const { openWindow, browser } = await connect();
    const [context] = browser.contexts();
    if (!context) throw new Error('no context');
    const newSession = context.newCDPSession.bind(context);
    vi.spyOn(context, 'newCDPSession').mockImplementationOnce(async (page) => {
      const session = await newSession(page);
      const send = session.send.bind(session) as (method: string) => Promise<never>;
      vi.spyOn(session, 'send').mockImplementation((method) =>
        method.startsWith('Emulation.') ? Promise.reject(new Error('made up')) : send(method),
      );
      return session;
    });
    await expect(openWindow()).rejects.toThrow('HumanJS could not open a window in the browser.');
    expect(await theirTabs()).toEqual(before);

    await openWindow();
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

  describe('when the person quits', () => {
    let quitter: PersonsBrowser;
    beforeEach(async () => {
      quitter = await openPersonsBrowser(chromium.executablePath());
    });
    afterEach(() => quitter?.quit());

    it('says so, and lets go of what is left', async () => {
      const { openWindow, disconnect, browser } = await connect(quitter);
      const ours = await openWindow();
      await quitter.quit();
      await expect.poll(() => browser.isConnected()).toBe(false);

      await expect(openWindow()).rejects.toThrow('HumanJS is no longer connected to the browser');
      await ours.close();
      await disconnect();
      await disconnect();
    });

    it('says so instead of asking for permission', async () => {
      // A tab with a dialog keeps Playwright waiting, as an unanswered request for permission does.
      const tab = await quitter.openTab(`${site}/first`);
      await tab.ask('Delete it?');
      lookIn(quitter);
      const lines: string[] = [];
      const connecting = connectToMyBrowser({ onWaiting: (line) => lines.push(line) });
      const outcome = expect(connecting).rejects.toThrow(
        'Chromium was closed. Open it and try again.',
      );
      await expect.poll(() => lines).toEqual(['Chromium is asking for permission: choose Allow.']);
      await quitter.quit();
      await outcome;
    });
  });
});
