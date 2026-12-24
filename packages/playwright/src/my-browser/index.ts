import type { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { sleep } from '@humanjs/core';
import type { Browser, BrowserContext, CDPSession, Dialog, Page } from 'playwright';
import { type InstallMouseHelperOptions, installMouseHelper } from '../mouse-helper';
import type { MyBrowserName } from './browsers';
import { chooseBrowser, type FoundBrowser, findOpenBrowsers } from './find';

/**
 * Working in the browser the person already has open: connecting to it, with
 * their permission, and opening a window of our own.
 *
 * Everything else in there is theirs. Their tabs are not read, changed or
 * closed, their dialogs are not answered, and neither is their browser closed.
 */

const DEFAULT_TIMEOUT_MS = 120_000;
/** How often to look whether the browser accepts connections by now. */
const POLL_MS = 500;
/** A browser that asks nobody connects well within this. */
const PERMISSION_LINE_AFTER_MS = 1000;
/** How long a browser that is quitting may hold on to its profile once the connection is gone. */
const QUITTING_MS = 2000;
const OPEN_WINDOW_TIMEOUT_MS = 30_000;

export interface MyBrowserOptions {
  /** Which browser to use. Only needed when several are open. */
  readonly browser?: MyBrowserName;
  /** The address of a browser started by hand. Skips looking for one. */
  readonly cdpUrl?: string;
  /**
   * How long to wait for the person to tick the checkbox, and then again for
   * them to give permission. Defaults to two minutes.
   */
  readonly timeoutMs?: number;
  /** Called with each thing the person has to do. By default it is written to stderr. */
  readonly onWaiting?: (instruction: string) => void;
  /** The visible cursor in our window, as in `createHuman`. Defaults to `true`. */
  readonly cursor?: boolean | InstallMouseHelperOptions;
}

/** A window of our own in the person's browser. */
export interface MyBrowserWindow {
  readonly page: Page;
  /** Closes the page and the tabs opened from it, and no other. Safe to call twice. */
  close(): Promise<void>;
}

/** A connection to the person's browser. */
export interface MyBrowser {
  /** What people call the browser: 'Google Chrome', 'Dia'. */
  readonly name: string;
  readonly browser: Browser;
  /** Opens a window, in the profile the person used last. Asks for no new permission. */
  openWindow(): Promise<MyBrowserWindow>;
  /** Closes our windows and then the connection. The browser stays open. */
  disconnect(): Promise<void>;
}

/** `noDefaults` came with 1.60. An older version ignores it and changes the person's tabs. */
function assertPlaywrightLeavesTabsAlone(): void {
  // This is published as CommonJS too, and `import.meta` is empty there.
  const require = createRequire(typeof __filename === 'string' ? __filename : import.meta.url);
  const { version } = require('playwright/package.json') as { version: string };
  const [major = 0, minor = 0] = version.split('.').map(Number);
  if (major > 1 || (major === 1 && minor >= 60)) return;
  throw new Error(
    `Using your own browser needs Playwright 1.60 or later; this project has ${version}.`,
  );
}

async function connectOverCDP(
  address: string,
  timeoutMs: number,
  sayItIsWaiting: () => void,
): Promise<Browser> {
  const { chromium } = await import('playwright');
  const waiting = setTimeout(sayItIsWaiting, PERMISSION_LINE_AFTER_MS);
  try {
    // By default Playwright changes how every tab looks and where it downloads
    // to. Zero would mean no limit to it.
    const options = { noDefaults: true, timeout: Math.max(1, timeoutMs) };
    return await chromium.connectOverCDP(address, options);
  } finally {
    clearTimeout(waiting);
  }
}

/**
 * Why connecting failed when the browser had let us in, or null if it had not.
 * Playwright waits for every tab to answer, and a tab with a dialog does not.
 */
function stuckTab(browser: string, error: unknown): Error | null {
  if (!String(error).includes('<ws connected>')) return null;
  return new Error(
    `${browser} let HumanJS connect, but one of its tabs does not answer. ` +
      'Look for one that shows a dialog or is stuck, close it and try again.',
  );
}

const wasClosed = ({ name }: FoundBrowser) =>
  new Error(`${name} was closed. Open it and try again.`);

const lookAgain = async ({ id }: FoundBrowser): Promise<FoundBrowser | undefined> =>
  (await findOpenBrowsers()).find((browser) => browser.id === id);

/** The address of the browser, once the person has made it accept connections. */
async function waitForAddress(
  chosen: FoundBrowser,
  timeoutMs: number,
  say: (instruction: string) => void,
): Promise<string> {
  const { name, endpoint } = chosen;
  if (endpoint !== null) return endpoint;

  say(
    `${name} is open, but it is not accepting connections yet.\n` +
      `In ${name}, open  chrome://inspect/#remote-debugging  and tick the checkbox.`,
  );
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    const now = await lookAgain(chosen);
    if (!now) throw wasClosed(chosen);
    if (now.endpoint !== null) return now.endpoint;
  }
  throw new Error(
    `${name} did not start accepting connections. If the checkbox is greyed out, ` +
      'whoever manages this computer has switched it off.',
  );
}

/** Waits for `connecting`, but no longer than the browser is open: Playwright can miss that it quit. */
async function whileOpen(chosen: FoundBrowser, connecting: Promise<Browser>): Promise<Browser> {
  let isSettled = false;
  const settle = () => {
    isSettled = true;
  };
  connecting.then(settle, settle);
  const watch = async (): Promise<Browser> => {
    while (!isSettled) {
      await sleep(POLL_MS);
      if (isSettled || (await lookAgain(chosen))) continue;
      // Should it connect after all, nobody is waiting for it any more.
      connecting.then((browser) => browser.close()).catch(() => undefined);
      throw wasClosed(chosen);
    }
    return connecting;
  };
  return Promise.race([connecting, watch()]);
}

/** Whether the browser is still open after it dropped the connection. */
async function isStillOpen(chosen: FoundBrowser): Promise<boolean> {
  const deadline = Date.now() + QUITTING_MS;
  while (true) {
    const now = await lookAgain(chosen);
    if (!now) return false;
    if (now.endpoint !== null || Date.now() >= deadline) return true;
    await sleep(POLL_MS);
  }
}

/** Connects to the browser that is open. Errors never carry its address, which gives access to it. */
async function connectToOpenBrowser(
  wanted: MyBrowserName | undefined,
  timeoutMs: number,
  say: (instruction: string) => void,
): Promise<{ browser: Browser; name: string }> {
  const chosen = chooseBrowser(await findOpenBrowsers(), wanted);
  const { name } = chosen;
  const address = await waitForAddress(chosen, timeoutMs, say);
  try {
    const connecting = connectOverCDP(address, timeoutMs, () =>
      say(`${name} is asking for permission: choose Allow.`),
    );
    return { browser: await whileOpen(chosen, connecting), name };
  } catch (error) {
    if (!(await isStillOpen(chosen))) throw wasClosed(chosen);
    // The hint is for a port that belongs to another program by now.
    throw (
      stuckTab(name, error) ??
      new Error(
        `${name} did not let HumanJS connect. Try again and choose Allow.\nIf it did not ask, ` +
          `open  chrome://inspect/#remote-debugging  in ${name} and check that the box is ticked.`,
      )
    );
  }
}

/** Connects to a browser started by hand. Errors name its host only: the rest can hold a token. */
async function connectToAddress(
  cdpUrl: string,
  timeoutMs: number,
  say: (instruction: string) => void,
): Promise<{ browser: Browser; name: string }> {
  const host = URL.canParse(cdpUrl) ? new URL(cdpUrl).host : '';
  if (!host) throw new Error('`cdpUrl` has to be an address like http://localhost:9222.');
  const subject = `The browser at ${host}`;
  try {
    const browser = await connectOverCDP(cdpUrl, timeoutMs, () =>
      say(`${subject} has not answered yet. If it is asking for permission, choose Allow.`),
    );
    // 'Vivaldi/8.1' from some browsers, and only the number from most.
    const name = /^[^\d/]+/.exec(browser.version())?.[0].trim();
    return { browser, name: name || 'the browser' };
  } catch (error) {
    throw (
      stuckTab(subject, error) ??
      new Error(
        `HumanJS could not connect to a browser at ${host}. ` +
          'Check the address, and that the browser was started with --remote-debugging-port.',
      )
    );
  }
}

/** How many listeners a page or a context has. Playwright has the method and not the type. */
const listeners = (target: BrowserContext | Page, event: string): number =>
  (target as unknown as EventEmitter).listenerCount(event);

/** A promise, and how to settle it from outside. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  // It may fail before anybody waits for it.
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

/** Tabs that close together: the one we opened, and what was opened from it. */
interface OurWindow {
  isClosing: boolean;
}

/** A tab we opened, or that a tab of ours opened. */
class OurTab {
  /** Playwright's page for it, as soon as it is known. */
  page: Page | null = null;
  isClosed = false;
  readonly ready = deferred<Page>();
  readonly closed = deferred<void>();

  constructor(
    readonly id: string,
    readonly window: OurWindow,
    readonly opener: OurTab | null,
  ) {}

  markClosed(): void {
    this.isClosed = true;
    this.ready.reject(new Error('It was closed before it was ready.'));
    this.closed.resolve();
  }
}

/** Which tab of ours a page is, for every page that showed up since we connected. */
const tabOf = new WeakMap<Page, Promise<OurTab | null>>();

/**
 * Which tabs of the browser are ours.
 *
 * They are followed by the id the browser gives them, since it also says who
 * opened each one. Playwright does not when the opener has closed by the time
 * it tells about the page: a tab that opens the next one and leaves, or one
 * that opens while we close the window. Those would stay behind.
 *
 * Of a tab that is not ours, that id is all that is looked at.
 */
class OurTabs {
  /** By id. Closed ones too, because a tab they opened can still turn up. */
  readonly #tabs = new Map<string, OurTab>();
  /** Windows the browser has not given an id for yet. */
  readonly #creating = new Set<Promise<unknown>>();
  readonly #context: BrowserContext;
  readonly #session: CDPSession;
  readonly #cursor: InstallMouseHelperOptions | null;

  constructor(
    context: BrowserContext,
    session: CDPSession,
    cursor: InstallMouseHelperOptions | null,
  ) {
    this.#context = context;
    this.#session = session;
    this.#cursor = cursor;
  }

  async follow(): Promise<void> {
    this.#context.on('page', (page) => {
      tabOf.set(
        page,
        this.#recognize(page).catch(() => null), // It closed meanwhile.
      );
    });
    this.#session.on('Target.targetCreated', ({ targetInfo: { targetId, openerId } }) => {
      const opener = this.#tabs.get(openerId ?? '');
      if (opener) this.#add(targetId, opener.window, opener);
    });
    this.#session.on('Target.targetDestroyed', ({ targetId }) => {
      this.#tabs.get(targetId)?.markClosed();
    });
    await this.#session.send('Target.setDiscoverTargets', {
      discover: true,
      filter: [{ type: 'page' }],
    });
  }

  /** Opens the first tab of a window. When this fails, closing the window is still up to the caller. */
  async open(window: OurWindow): Promise<Page> {
    const creating = this.#session
      .send('Target.createTarget', { url: 'about:blank', newWindow: true })
      .then(({ targetId }) => this.#add(targetId, window, null));
    this.#creating.add(creating);
    try {
      return await (await creating).ready.promise;
    } finally {
      this.#creating.delete(creating);
    }
  }

  async close(window: OurWindow): Promise<void> {
    window.isClosing = true;
    const left = () =>
      [...this.#tabs.values()].filter((tab) => tab.window === window && !tab.isClosed);
    // Again until none is left, because a tab can open another on its way out.
    for (let tabs = left(); tabs.length > 0; tabs = left()) {
      await Promise.all(
        tabs.map(async (tab) => {
          const closing = tab.page ? tab.page.close() : this.#closeById(tab);
          await closing.catch(() => undefined); // The person was faster.
          await tab.closed.promise;
        }),
      );
    }
  }

  /** The browser is gone, and every tab with it. */
  markAllClosed(): void {
    for (const tab of this.#tabs.values()) tab.markClosed();
  }

  #add(id: string, window: OurWindow, opener: OurTab | null): OurTab {
    const tab = new OurTab(id, window, opener);
    this.#tabs.set(id, tab);
    // Nobody waits for a tab that turns up this late, such as the first one of
    // a window that took too long to open.
    if (window.isClosing) this.#closeById(tab).catch(() => undefined);
    return tab;
  }

  async #closeById({ id }: OurTab): Promise<void> {
    await this.#session.send('Target.closeTarget', { targetId: id });
  }

  /** The tab of ours that a new page is, if it is one. */
  async #recognize(page: Page): Promise<OurTab | null> {
    const opener = await page.opener();
    const isOurs = opener ? await tabOf.get(opener) : this.#isExpected(page);
    if (!isOurs) return null;

    const session = await this.#context.newCDPSession(page);
    const { targetInfo } = await session.send('Target.getTargetInfo');
    await Promise.allSettled(this.#creating);
    const tab = this.#tabs.get(targetInfo.targetId);
    if (!tab) {
      await session.detach();
      return null;
    }
    tab.page = page;
    this.#prepare(page, session).then(() => tab.ready.resolve(page), tab.ready.reject);
    return tab;
  }

  /**
   * Whether a page that nobody seems to have opened can be a tab of ours we are
   * waiting for. Only then is it asked for its id, which means connecting to it.
   */
  #isExpected(page: Page): boolean {
    const waiting = [...this.#tabs.values()].filter((tab) => !tab.page && !tab.isClosed);
    const isOpeningWindow = this.#creating.size > 0 || waiting.some((tab) => !tab.opener);
    return (
      (isOpeningWindow && page.url() === 'about:blank') ||
      waiting.some(({ opener }) => opener?.isClosed || opener?.page?.isClosed())
    );
  }

  /** `session` has to stay open: what it switches on ends with it. */
  async #prepare(page: Page, session: CDPSession): Promise<void> {
    await Promise.all([
      // A page that is covered by another window stops drawing, and then clicks
      // wait for it forever.
      session.send('Emulation.setFocusEmulationEnabled', { enabled: true }),
      this.#cursor && installMouseHelper(page, this.#cursor),
    ]);
  }
}

/**
 * Does for the pages of ours what Playwright does by itself when nobody listens
 * for dialogs, and leaves the rest to the person.
 */
function answerOurDialogs(context: BrowserContext): void {
  context.on('dialog', async (dialog: Dialog) => {
    const page = dialog.page();
    // Before waiting for anything: a listener added with `once` is gone by then.
    const isHandled =
      page === null || listeners(page, 'dialog') > 0 || listeners(context, 'dialog') > 1;
    if (isHandled || !(await tabOf.get(page))) return;
    // Accepting this one means letting the page go where it was sent.
    const answer = dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss();
    await answer.catch(() => undefined); // The page closed.
  });
}

async function takeCareOf(
  browser: Browser,
  name: string,
  cursor: InstallMouseHelperOptions | null,
): Promise<MyBrowser> {
  // Playwright dismisses every dialog in the browser until somebody listens. It
  // does while it connects, which cannot be helped from here, so nothing that
  // takes time may come before this.
  const [context] = browser.contexts();
  if (!context) throw new Error('It has no profile open.');
  answerOurDialogs(context);

  const ours = new OurTabs(context, await browser.newBrowserCDPSession(), cursor);
  browser.on('disconnected', () => ours.markAllClosed());
  await ours.follow();

  const windows = new Set<OurWindow>();
  const opening = new Set<Promise<MyBrowserWindow>>();
  let leaving: Promise<void> | undefined;

  const assertConnected = () => {
    if (leaving) {
      throw new Error(`HumanJS disconnected from ${name}. Connect again to open a window.`);
    }
    if (!browser.isConnected()) {
      throw new Error(
        `HumanJS is no longer connected to ${name}: it was closed, or it ended the connection. ` +
          'Connect again to open a window.',
      );
    }
  };

  const open = async (): Promise<MyBrowserWindow> => {
    const window: OurWindow = { isClosing: false };
    windows.add(window);
    const close = async () => {
      await ours.close(window);
      windows.delete(window);
    };
    try {
      const tooLong = AbortSignal.timeout(OPEN_WINDOW_TIMEOUT_MS);
      const page = await Promise.race([
        ours.open(window),
        new Promise<never>((_, reject) => {
          tooLong.addEventListener('abort', () => reject(tooLong.reason));
        }),
      ]);
      return { page, close };
    } catch (cause) {
      await close();
      if (!browser.isConnected()) assertConnected();
      throw new Error(`HumanJS could not open a window in ${name}. Try again.`, { cause });
    }
  };

  return {
    name,
    browser,
    async openWindow() {
      assertConnected();
      const window = open();
      opening.add(window);
      try {
        return await window;
      } finally {
        opening.delete(window);
      }
    },
    disconnect() {
      leaving ??= (async () => {
        await Promise.allSettled(opening);
        await Promise.all([...windows].map((window) => ours.close(window)));
        await browser.close();
      })();
      return leaving;
    },
  };
}

/**
 * Connects to the browser the person already has open, waiting for them to make
 * it accept connections and to give permission.
 *
 * Whoever connects can reach the whole profile, so this is for code the person
 * decided to run in their browser. It needs Chrome 144 or a browser made from
 * it, and Playwright 1.60.
 *
 * @example
 * ```ts
 * const mine = await connectToMyBrowser({ browser: 'chrome' });
 * const { page, close } = await mine.openWindow();
 * await page.goto('https://example.com');
 * await close();
 * await mine.disconnect();
 * ```
 */
export async function connectToMyBrowser(options: MyBrowserOptions = {}): Promise<MyBrowser> {
  const { cdpUrl, timeoutMs = DEFAULT_TIMEOUT_MS, cursor = true } = options;
  const say = options.onWaiting ?? ((instruction: string) => console.error(instruction));

  assertPlaywrightLeavesTabsAlone();
  const { browser, name } =
    cdpUrl === undefined
      ? await connectToOpenBrowser(options.browser, timeoutMs, say)
      : await connectToAddress(cdpUrl, timeoutMs, say);
  try {
    return await takeCareOf(browser, name, cursor === true ? {} : cursor || null);
  } catch (cause) {
    await browser.close();
    throw new Error(`HumanJS lost the connection to ${name}. Try again.`, { cause });
  }
}

/**
 * Opens a window in the browser the person already has open: both steps of
 * {@link connectToMyBrowser} in one. Closing the window also disconnects.
 *
 * @example
 * ```ts
 * const { page, close } = await openInMyBrowser();
 * const human = await createHuman(page);
 * await human.goto('https://example.com');
 * await close();
 * ```
 */
export async function openInMyBrowser(
  options: MyBrowserOptions = {},
): Promise<MyBrowserWindow & { readonly name: string }> {
  const { name, openWindow, disconnect } = await connectToMyBrowser(options);
  try {
    const { page } = await openWindow();
    return { name, page, close: disconnect };
  } catch (error) {
    await disconnect();
    throw error;
  }
}
