/**
 * Working in the browser the person has open, for `--my-browser`.
 *
 * It is theirs, and all that is ours in it is one window at a time. Playwright
 * only knows about our pages there, so what is set on their context reaches
 * nothing of the person's.
 */

import { connectToMyBrowser, type MyBrowser, type MyBrowserWindow } from '@humanjs/playwright';
import type { Page } from 'playwright';
import type { CliOptions } from './args';
import { SetupError } from './browser';
import { closeBeforeExit, untilExit } from './exit';
import { applyMedia } from './media';
import { PageError } from './page-error';

/** What the person has to know meanwhile. stdout is for what the command reports. */
const say = (line: string): void => console.error(line);

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Names the browsers to choose from the way they are typed here. The library
 * only gives their names: 'Say which one to use: chrome or dia.'
 */
function withFlags(message: string): string {
  return message.replace(/(?<=Say which one to use: .*)\b(?!or\b)[\w-]+/g, '--my-browser=$&');
}

async function connect(browser: CliOptions['myBrowser']): Promise<MyBrowser> {
  let mine: MyBrowser;
  try {
    mine = await connectToMyBrowser({
      ...(typeof browser === 'string' ? { browser } : {}),
      onWaiting: say,
      // Whoever opens a page decides about it.
      cursor: false,
    });
  } catch (error) {
    // Each of them says what the person can do about it.
    throw new SetupError(withFlags(messageOf(error)));
  }
  say(`✓ Connected to ${mine.name}`);
  return mine;
}

/**
 * Runs `use` with a connection to the browser that `--my-browser` asks for, or
 * with null without the flag. There is one for the whole command: the browser
 * asks for permission every time that something connects.
 *
 * However the command ends, our window is closed first, unless it is killed.
 */
export async function withMyBrowser<T>(
  options: CliOptions,
  use: (mine: MyBrowser | null) => Promise<T>,
): Promise<T> {
  if (options.myBrowser === undefined) return use(null);
  const mine = await connect(options.myBrowser);
  const isClosed = closeBeforeExit(() => mine.disconnect());

  // An error that nobody catches ends the process as it is, and one `await`
  // missing in a flow is enough for that. Here it ends the flow instead.
  let onUncaught: (error: unknown) => void = () => {};
  const uncaught = new Promise<never>((_, reject) => {
    onUncaught = reject;
  });
  process.on('uncaughtException', onUncaught);

  const [context] = mine.browser.contexts();
  if (options.timeoutMs !== undefined) context?.setDefaultTimeout(options.timeoutMs);
  // For the pages that ours open. They have started by now.
  context?.on('page', (page) => {
    applyMedia(page, options).catch(() => undefined); // It closed meanwhile.
  });

  try {
    const result = await Promise.race([use(mine), uncaught]);
    await mine.disconnect();
    // What nobody waited for fails when its page closes, if not before.
    return await Promise.race([uncaught, result]);
  } finally {
    await mine.disconnect();
    await untilExit();
    process.off('uncaughtException', onUncaught);
    isClosed();
  }
}

const browserWasClosed = (mine: MyBrowser): string =>
  `${mine.name} was closed, or ended the connection, before this was done.`;

/**
 * Why something failed in our window, if it is because the window is gone.
 * Playwright says that a page, a context or a browser was closed, and the
 * person only closed a window.
 */
export async function explainClosing(
  mine: MyBrowser,
  page: Page,
  error: unknown,
): Promise<string | null> {
  const message = messageOf(error);
  if (message.includes('net::ERR_ABORTED')) {
    // A page that was loading gives up before it hears that it was closed.
    if (!page.isClosed()) await page.waitForEvent('close', { timeout: 500 }).catch(() => undefined);
  } else if (!(error instanceof PageError) && !message.includes('has been closed')) {
    return null; // It failed by itself, whatever became of the window.
  }
  if (!mine.browser.isConnected()) return browserWasClosed(mine);
  return page.isClosed() ? 'The window was closed before this was done.' : null;
}

async function openWindow(mine: MyBrowser): Promise<MyBrowserWindow> {
  try {
    return await mine.openWindow();
  } catch (error) {
    if (!mine.browser.isConnected()) throw new PageError(browserWasClosed(mine));
    throw new SetupError(messageOf(error));
  }
}

/** Runs `use` in a window of its own, set up the way the flags ask, and closes the window. */
export async function inWindow<T>(
  mine: MyBrowser,
  options: CliOptions,
  use: (page: Page) => Promise<T>,
): Promise<T> {
  const { page, close } = await openWindow(mine);
  try {
    await applyMedia(page, options);
    return await use(page);
  } catch (error) {
    const reason = await explainClosing(mine, page, error);
    throw reason === null ? error : new PageError(reason);
  } finally {
    await close().catch((error) => say(`${messageOf(error)} Close it yourself.`));
  }
}
