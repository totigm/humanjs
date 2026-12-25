import { sleep } from '@humanjs/core';
import type { Browser, Page } from 'playwright';
import { type InstallMouseHelperOptions, installMouseHelper } from '../mouse-helper';
import { type MyBrowserName, parseMyBrowserName } from './browsers';
import {
  assertPlaywrightTakesTransport,
  type Connection,
  connectToAddress,
  connectToOpenBrowser,
} from './connect';
import { OurWindow } from './transport';
import { within } from './within';

/**
 * Working in the browser the person already has open: connecting to it, with
 * their permission, and opening a window of our own.
 *
 * Everything else in there is theirs. Their tabs are not read, changed or
 * closed, their dialogs are not answered, and neither is their browser closed.
 */

const DEFAULT_TIMEOUT_MS = 120_000;
const OPEN_WINDOW_TIMEOUT_MS = 30_000;
const START_DRAWING_MS = 10_000;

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
  /**
   * Closes the page and the tabs opened from it, and no other. Safe to call twice.
   *
   * A tab opened from a link with Cmd, Ctrl or Shift, or with a middle click,
   * counts as the person's, because the browser does not say who opened it. It
   * stays open, and so does the window it is in.
   *
   * In a browser that hangs, the window can stay. For a window of
   * {@link MyBrowser.openWindow} this then rejects after ten seconds. For the one
   * of {@link openInMyBrowser} it also disconnects, so it resolves, after eleven.
   */
  close(): Promise<void>;
}

/** A connection to the person's browser. */
export interface MyBrowser {
  /** What people call the browser: 'Google Chrome', 'Dia'. */
  readonly name: string;
  /**
   * With our pages only. Closing it, or its context, does what `disconnect()` does.
   * Open windows with {@link openWindow}: pages of a context you add have no
   * visible cursor, and can be slow while another tab covers them.
   */
  readonly browser: Browser;
  /** Opens a window, in the profile the person used last. Asks for no new permission. */
  openWindow(): Promise<MyBrowserWindow>;
  /**
   * Closes our windows and then the connection. The browser stays open. In one
   * that hangs, this resolves after eleven seconds, and the windows can stay.
   */
  disconnect(): Promise<void>;
}

/** The id the browser has for a page. */
async function targetOf(page: Page): Promise<string> {
  const session = await page.context().newCDPSession(page);
  const { targetInfo } = await session.send('Target.getTargetInfo');
  await session.detach();
  return targetInfo.targetId;
}

/**
 * Has the browser go on drawing a page that another tab covers.
 *
 * It draws such a page about once a second, also when the page is told that it
 * has the focus; that was so on Linux, and not on macOS. Playwright waits for it
 * at each step of the mouse, so a movement of half a second took half a minute.
 * A page that is being filmed is drawn as if it was in sight. Unlike with
 * `bringToFront()`, the person keeps the keyboard and the tab they are looking at.
 *
 * Nobody watches the film: it is a few pixels, and the browser stops sending it
 * when nobody says that it arrived. It ends with the page or with the connection.
 *
 * Chromium 162 draws a page that has the focus emulated (4db5a5cccbb5), as ours
 * have. This can go once no older browser is supported.
 */
async function keepDrawing(page: Page): Promise<void> {
  const session = await page.context().newCDPSession(page);
  const deadline = Date.now() + START_DRAWING_MS;
  while (!page.isClosed()) {
    try {
      await session.send('Page.startScreencast', {
        format: 'jpeg',
        quality: 1,
        maxWidth: 16,
        maxHeight: 16,
        everyNthFrame: 1000,
      });
      return;
    } catch (error) {
      // It refuses while another page takes the place of this one, as in a popup
      // that redirects.
      if (Date.now() > deadline) throw error;
      await sleep(20);
    }
  }
}

async function takeCareOf(
  { name, browser, targets }: Connection,
  cursor: InstallMouseHelperOptions | null,
): Promise<MyBrowser> {
  // It has only pages of ours in it, whatever the person opens.
  const [context] = browser.contexts();
  if (!context) throw new Error('It has no profile open.');
  if (cursor) await installMouseHelper(context, cursor);

  /** Who waits for the first page of a window. */
  const waiting = new Map<OurWindow, (page: Page) => void>();
  context.on('page', async (page) => {
    keepDrawing(page).catch(() => undefined); // It closed meanwhile, or is only slower.
    if (waiting.size === 0) return;
    const target = await targetOf(page).catch(() => ''); // It closed meanwhile.
    const window = targets.windowOf(target);
    if (window) waiting.get(window)?.(page);
  });

  const firstPageOf = async (window: OurWindow): Promise<Page> => {
    const page = new Promise<Page>((resolve) => waiting.set(window, resolve));
    await targets.open(window);
    const closed = window.whenEmpty().then(() => {
      throw new Error('It was closed before it was ready.');
    });
    return Promise.race([page, closed]);
  };

  const assertConnected = () => {
    if (targets.isLeaving) {
      throw new Error(`HumanJS disconnected from ${name}. Connect again to open a window.`);
    }
    if (!targets.isOpen) {
      throw new Error(
        `HumanJS is no longer connected to ${name}: it was closed, or it ended the connection. ` +
          'Connect again to open a window.',
      );
    }
  };

  const openWindow = async (): Promise<MyBrowserWindow> => {
    assertConnected();
    const window = new OurWindow();
    try {
      const page = await within(OPEN_WINDOW_TIMEOUT_MS, firstPageOf(window));
      return {
        page,
        async close() {
          await targets.closeWindow(window).catch((cause) => {
            throw new Error(`HumanJS could not close its window in ${name}.`, { cause });
          });
          await page.close(); // Playwright hears about it a moment later than we do.
        },
      };
    } catch (cause) {
      await targets.closeWindow(window).catch(() => undefined);
      assertConnected();
      throw new Error(`HumanJS could not open a window in ${name}. Try again.`, { cause });
    } finally {
      waiting.delete(window);
    }
  };

  return {
    name,
    browser,
    openWindow,
    disconnect() {
      targets.isLeaving = true; // Playwright takes a moment to get there.
      return browser.close();
    },
  };
}

/**
 * Connects to the browser the person already has open, waiting for them to make
 * it accept connections and to give permission.
 *
 * Whoever connects can reach the whole profile, so this is for code the person
 * decided to run in their browser. It needs Chrome 144 or a browser made from
 * it, and Playwright 1.61.
 *
 * @example
 * ```ts
 * const mine = await connectToMyBrowser({ browser: 'chrome' });
 * try {
 *   const { page } = await mine.openWindow();
 *   await page.goto('https://example.com');
 * } finally {
 *   await mine.disconnect();
 * }
 * ```
 */
export async function connectToMyBrowser(options: MyBrowserOptions = {}): Promise<MyBrowser> {
  const { browser, cdpUrl, timeoutMs = DEFAULT_TIMEOUT_MS, cursor = true } = options;
  const say = options.onWaiting ?? ((instruction: string) => console.error(instruction));

  assertPlaywrightTakesTransport();
  // Plain JavaScript can pass any text for it.
  const wanted = browser === undefined ? undefined : parseMyBrowserName(browser);
  const connection =
    cdpUrl === undefined
      ? await connectToOpenBrowser(wanted, timeoutMs, say)
      : await connectToAddress(cdpUrl, timeoutMs, say);
  try {
    return await takeCareOf(connection, cursor === true ? {} : cursor || null);
  } catch (cause) {
    await connection.browser.close();
    throw new Error(`HumanJS lost the connection to ${connection.name}. Try again.`, { cause });
  }
}

/**
 * Opens a window in the browser the person already has open: both steps of
 * {@link connectToMyBrowser} in one. Closing the window also disconnects.
 *
 * Whoever connects can reach the whole profile, so this is for code the person
 * decided to run in their browser.
 *
 * The window stays open if the program ends before it calls `close()`. In a
 * browser that hangs, `close()` resolves after eleven seconds, and the window can
 * stay there too.
 *
 * @example
 * ```ts
 * const { page, close } = await openInMyBrowser();
 * try {
 *   const human = await createHuman(page);
 *   await human.goto('https://example.com');
 * } finally {
 *   await close();
 * }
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
