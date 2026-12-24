import type { Browser, Page } from 'playwright';
import { type InstallMouseHelperOptions, installMouseHelper } from '../mouse-helper';
import type { MyBrowserName } from './browsers';
import {
  assertPlaywrightTakesTransport,
  type Connection,
  connectToAddress,
  connectToOpenBrowser,
} from './connect';
import { OurWindow } from './transport';

/**
 * Working in the browser the person already has open: connecting to it, with
 * their permission, and opening a window of our own.
 *
 * Everything else in there is theirs. Their tabs are not read, changed or
 * closed, their dialogs are not answered, and neither is their browser closed.
 */

const DEFAULT_TIMEOUT_MS = 120_000;
const OPEN_WINDOW_TIMEOUT_MS = 30_000;
const CLOSE_WINDOW_TIMEOUT_MS = 10_000;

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

/** Waits for something, but not forever. */
async function within<T>(milliseconds: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const tooLong = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`It took longer than ${milliseconds / 1000} seconds.`)),
      milliseconds,
    );
  });
  try {
    return await Promise.race([work, tooLong]);
  } finally {
    clearTimeout(timer);
  }
}

/** The id the browser has for a page. */
async function targetOf(page: Page): Promise<string> {
  const session = await page.context().newCDPSession(page);
  const { targetInfo } = await session.send('Target.getTargetInfo');
  await session.detach();
  return targetInfo.targetId;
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

  let leaving: Promise<void> | undefined;

  const assertConnected = () => {
    if (leaving) {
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
    const closeTabs = () => within(CLOSE_WINDOW_TIMEOUT_MS, targets.closeWindow(window));
    try {
      const page = await within(OPEN_WINDOW_TIMEOUT_MS, firstPageOf(window));
      return {
        page,
        async close() {
          await closeTabs().catch((cause) => {
            throw new Error(`HumanJS could not close its window in ${name}.`, { cause });
          });
          await page.close(); // Playwright hears about it a moment later than we do.
        },
      };
    } catch (cause) {
      await closeTabs().catch(() => undefined);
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
      leaving ??= (async () => {
        // A browser that hangs closes nothing, and that is no reason to stay.
        await within(CLOSE_WINDOW_TIMEOUT_MS, targets.closeAllWindows()).catch(() => undefined);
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
 * it, and Playwright 1.61.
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

  assertPlaywrightTakesTransport();
  const connection =
    cdpUrl === undefined
      ? await connectToOpenBrowser(options.browser, timeoutMs, say)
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
