/**
 * Working in the browser the person has open, for `--my-browser`.
 *
 * It is theirs, and all that is ours in it is one window at a time. Playwright
 * only knows about our pages there, so what is set on their context reaches
 * nothing of the person's.
 */

import { setTimeout as sleep } from 'node:timers/promises';
import { connectToMyBrowser, type MyBrowser, type MyBrowserWindow } from '@humanjs/playwright';
import type { Browser, Page } from 'playwright';
import type { CliOptions } from './args';
import { SetupError } from './browser';
import { closeBeforeExit, untilExit } from './exit';
import { applyMedia } from './media';
import { PageError } from './page-error';

/**
 * How long the rest of the news may take, in ms, once something failed because
 * a page is gone. It comes in pieces: that the page is closed, and then that it
 * was the browser.
 */
const SETTLING_MS = 500;

/**
 * How long Playwright gets to delete its temporary folder, in ms, once the
 * browser is gone. It takes a few, and there is no way to know when it is done.
 */
const CLEANING_MS = 200;

/** The person's browser, for as long as a command works in it. */
export interface BorrowedBrowser extends Pick<MyBrowser, 'name' | 'browser' | 'openWindow'> {
  /** Whether the flow may close the page and go on without it. */
  readonly flowMayClose: boolean;
  /** Rejects when something fails that nobody waits for. Never resolves. */
  readonly uncaught: Promise<never>;
  /** Whether the connection was ended from here, by the command or by its flow. */
  hasLeft(): boolean;
}

/** The window, or the whole browser, was closed under what was going on in it. */
export class WindowGoneError extends PageError {}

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
  use: (mine: BorrowedBrowser | null) => Promise<T>,
  { flowMayClose = false }: { readonly flowMayClose?: boolean } = {},
): Promise<T> {
  if (options.myBrowser === undefined) return use(null);
  const { name, browser, openWindow, disconnect } = await connect(options.myBrowser);
  const [context] = browser.contexts();

  // A flow may close the browser or the context, which closes our window and
  // ends the connection. That looks the same as when the person takes them away.
  let hasLeft = false;
  for (const closable of [browser, context]) {
    if (!closable) continue;
    const close = closable.close.bind(closable);
    closable.close = (why) => {
      hasLeft = true;
      return close(why);
    };
  }
  const leave = (): Promise<void> => {
    hasLeft = true;
    return disconnect();
  };
  const isClosed = closeBeforeExit(leave);

  // An error that nobody catches ends the process as it is, and one `await`
  // missing in a flow is enough for that. Here it ends the flow instead.
  let onUncaught: (error: unknown) => void = () => {};
  const uncaught = new Promise<never>((_, reject) => {
    onUncaught = reject;
  });
  uncaught.catch(() => undefined); // It may come when nobody is listening yet.
  process.on('uncaughtException', onUncaught);

  if (options.timeoutMs !== undefined) context?.setDefaultTimeout(options.timeoutMs);
  // For the pages that ours open. They have started by now.
  context?.on('page', (page) => {
    applyMedia(page, options).catch(() => undefined); // It closed meanwhile.
  });

  try {
    const result = await use({
      name,
      browser,
      openWindow,
      flowMayClose,
      uncaught,
      hasLeft: () => hasLeft,
    });
    await leave();
    // What nobody waited for fails when its page closes, if not before.
    return await Promise.race([uncaught, result]);
  } finally {
    const wasTakenAway = !hasLeft && !browser.isConnected();
    await leave();
    if (wasTakenAway) await sleep(CLEANING_MS);
    await untilExit();
    process.off('uncaughtException', onUncaught);
    isClosed();
  }
}

/** Waits for an event, for as long as the news may take. */
const aMoment = (arrange: (done: () => void) => void): Promise<void> =>
  new Promise((resolve) => {
    arrange(resolve);
    setTimeout(resolve, SETTLING_MS);
  });

/** Whether the browser is gone. Playwright says that a while after what was open in it. */
async function isGone(browser: Browser): Promise<boolean> {
  if (browser.isConnected()) await aMoment((done) => browser.once('disconnected', done));
  return !browser.isConnected();
}

const browserWasClosed = (name: string): string =>
  `${name} was closed, or ended the connection, before this was done.`;

/**
 * Says that the window or the browser is gone, if that is why something failed
 * in our window, and returns null if it is not. Playwright says that a page, a
 * context or a browser was closed, and the person only closed a window.
 */
export async function explainClosing(
  mine: BorrowedBrowser,
  page: Page,
  error: unknown,
): Promise<WindowGoneError | null> {
  if (error instanceof WindowGoneError) return error;
  if (mine.hasLeft()) return null; // Nobody took it away.
  const message = messageOf(error);
  if (message.includes('net::ERR_ABORTED')) {
    // A page that was loading gives up before it hears that it was closed.
    if (!page.isClosed()) await aMoment((done) => page.once('close', done));
  } else if (!(error instanceof PageError) && !message.includes('has been closed')) {
    return null; // It failed by itself, whatever became of the window.
  }
  const { browser, name } = mine;
  if (!page.isClosed() && browser.isConnected()) return null;
  return new WindowGoneError(
    (await isGone(browser))
      ? browserWasClosed(name)
      : 'The window was closed before this was done.',
  );
}

/**
 * Notices that the window is gone at once. A pause in a flow does not, and
 * neither does the flow if nothing comes after it.
 */
function watchWindow(mine: BorrowedBrowser, page: Page) {
  let onGone = () => {};
  const gone = new Promise<never>((_, reject) => {
    onGone = () => {
      if (!mine.hasLeft()) reject(new PageError('The window is gone.'));
    };
  });
  mine.browser.on('disconnected', onGone);
  if (!mine.flowMayClose) page.on('close', onGone);
  return {
    /** Rejects then, for {@link explainClosing} to say which of the two it was. */
    gone,
    stop() {
      mine.browser.off('disconnected', onGone);
      page.off('close', onGone);
    },
  };
}

async function openWindow({
  name,
  browser,
  openWindow,
}: BorrowedBrowser): Promise<MyBrowserWindow> {
  try {
    return await openWindow();
  } catch (error) {
    if (await isGone(browser)) throw new WindowGoneError(browserWasClosed(name));
    throw new SetupError(messageOf(error));
  }
}

/**
 * Runs `use` in a window of its own, set up the way the flags ask, and closes
 * the window. If the window goes away before that, it fails without waiting for
 * `use`, which may be in the middle of something and is left to itself: the
 * process is about to end.
 */
export async function inWindow<T>(
  mine: BorrowedBrowser,
  options: CliOptions,
  use: (page: Page) => Promise<T>,
): Promise<T> {
  const { page, close } = await openWindow(mine);
  const { gone, stop } = watchWindow(mine, page);
  const work = async () => {
    await applyMedia(page, options);
    return use(page);
  };
  try {
    return await Promise.race([work(), mine.uncaught, gone]);
  } catch (error) {
    throw (await explainClosing(mine, page, error)) ?? error;
  } finally {
    stop();
    await close().catch((error) => say(`${messageOf(error)} Close it yourself.`));
  }
}
