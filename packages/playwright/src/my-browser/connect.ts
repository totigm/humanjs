import { createRequire } from 'node:module';
import { sleep } from '@humanjs/core';
import type { Browser } from 'playwright';
import type { WebSocket } from 'ws';
import type { MyBrowserName } from './browsers';
import { chooseBrowser, type FoundBrowser, findOpenBrowsers } from './find';
import { OurTargets } from './transport';

/**
 * Getting into the browser of the person: waiting for them to make it accept
 * connections and to give permission, and saying what went wrong if they did not.
 *
 * Errors never carry the address of the browser, which gives access to it.
 */

/** How often to look whether the browser accepts connections by now. */
const POLL_MS = 500;
/** A browser that asks nobody connects well within this. */
const PERMISSION_LINE_AFTER_MS = 1000;
/** How long a browser that is quitting may hold on to its profile once the connection is gone. */
const QUITTING_MS = 2000;
/** Nobody is asked anything before the socket, so this only waits for a slow machine. */
const ASK_ADDRESS_MS = 30_000;
/** The longest that a timer can wait. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

const SOCKET_OPTIONS = {
  // One message at a time. Playwright finishes with each before the next, and
  // loses track of a page when it gets several at once.
  allowSynchronousEvents: false,
  // Both are usually on the same machine, where it costs more time than it saves.
  perMessageDeflate: false,
  followRedirects: true,
  maxPayload: 256 * 1024 * 1024,
  // How long to wait for a browser that hangs to say goodbye.
  closeTimeout: 1000,
};

/** What `playwright` has since 1.61, and its older types do not. */
interface PlaywrightWithTransport {
  readonly chromium: {
    connectOverCDP(
      transport: OurTargets,
      options: { readonly noDefaults: boolean; readonly timeout: number },
    ): Promise<Browser>;
  };
}

type Say = (instruction: string) => void;

export interface Connection {
  /** What people call the browser. */
  readonly name: string;
  readonly browser: Browser;
  readonly targets: OurTargets;
}

/** An older version would have to be told about every tab, and changes what the person sees in them. */
export function assertPlaywrightTakesTransport(): void {
  // This is published as CommonJS too, and `import.meta` is empty there.
  const require = createRequire(typeof __filename === 'string' ? __filename : import.meta.url);
  const { version } = require('playwright/package.json') as { version: string };
  const [major = 0, minor = 0] = version.split('.').map(Number);
  if (major > 1 || (major === 1 && minor >= 61)) return;
  throw new Error(
    `Using your own browser needs Playwright 1.61 or later; this project has ${version}.`,
  );
}

/**
 * An open socket to the browser, or null if it did not let us in.
 *
 * It leaves the socket waiting while the person decides, opens it when they
 * allow it, and drops it when they do not or when it quits.
 */
async function knock(
  address: string,
  timeoutMs: number,
  sayItIsWaiting: () => void,
): Promise<WebSocket | null> {
  const { WebSocket } = await import('ws');
  let socket: WebSocket;
  try {
    socket = new WebSocket(address, SOCKET_OPTIONS);
  } catch {
    return null; // It is not an address.
  }

  const timers: NodeJS.Timeout[] = [];
  let isOpen = false;
  try {
    isOpen = await new Promise<boolean>((resolve, reject) => {
      socket.once('open', () => resolve(true));
      // For good: an error that nobody listens to would end the process.
      socket.on('error', () => resolve(false));
      timers.push(
        setTimeout(() => resolve(false), Math.min(timeoutMs, MAX_TIMEOUT_MS)),
        setTimeout(() => {
          try {
            sayItIsWaiting();
          } catch (error) {
            reject(error);
          }
        }, PERMISSION_LINE_AFTER_MS),
      );
    });
  } finally {
    for (const timer of timers) clearTimeout(timer);
    if (!isOpen) socket.terminate();
  }
  return isOpen ? socket : null;
}

/** Gives Playwright a connection that is open. It never gets the address, so its errors do not have it. */
async function introduce(
  socket: WebSocket,
  timeoutMs: number,
): Promise<Pick<Connection, 'browser' | 'targets'>> {
  const targets = new OurTargets(socket);
  try {
    const { chromium } = (await import('playwright')) as unknown as PlaywrightWithTransport;
    const browser = await chromium.connectOverCDP(targets, {
      // Without this Playwright changes where the browser saves its downloads.
      noDefaults: true,
      // Zero would mean no limit to it.
      timeout: Math.max(1, Math.min(timeoutMs, MAX_TIMEOUT_MS)),
    });
    return { browser, targets };
  } catch (error) {
    await targets.close();
    throw error;
  }
}

const wasClosed = ({ name }: FoundBrowser) =>
  new Error(`${name} was closed. Open it and try again.`);

const lookAgain = async ({ id }: FoundBrowser): Promise<FoundBrowser | undefined> =>
  (await findOpenBrowsers()).find((browser) => browser.id === id);

/** The address of the browser, once the person has made it accept connections. */
async function waitForAddress(chosen: FoundBrowser, timeoutMs: number, say: Say): Promise<string> {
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

const lostConnection = (browser: string, cause: unknown) =>
  new Error(`HumanJS lost the connection to ${browser}. Try again.`, { cause });

/** Connects to a browser that is open on this machine. */
export async function connectToOpenBrowser(
  wanted: MyBrowserName | undefined,
  timeoutMs: number,
  say: Say,
): Promise<Connection> {
  const chosen = chooseBrowser(await findOpenBrowsers(), wanted);
  const { name } = chosen;
  const address = await waitForAddress(chosen, timeoutMs, say);

  const socket = await knock(address, timeoutMs, () =>
    say(`${name} is asking for permission: choose Allow.`),
  );
  if (!socket) {
    if (!(await isStillOpen(chosen))) throw wasClosed(chosen);
    // The hint is for a port that belongs to another program by now.
    throw new Error(
      `${name} did not let HumanJS connect. Try again and choose Allow.\nIf it did not ask, ` +
        `open  chrome://inspect/#remote-debugging  in ${name} and check that the box is ticked.`,
    );
  }

  try {
    return { name, ...(await introduce(socket, timeoutMs)) };
  } catch (cause) {
    throw (await isStillOpen(chosen)) ? lostConnection(name, cause) : wasClosed(chosen);
  }
}

/** The `ws://` address of the browser at an `http://` one, which it tells itself. Null if it does not. */
async function socketAddress(cdpUrl: URL, timeoutMs: number): Promise<string | null> {
  if (/^wss?:$/.test(cdpUrl.protocol)) return cdpUrl.href;
  const question = new URL(cdpUrl);
  question.pathname = `${question.pathname.replace(/\/$/, '')}/json/version/`;
  try {
    const signal = AbortSignal.timeout(Math.min(timeoutMs, ASK_ADDRESS_MS));
    const answer = await fetch(question, { signal });
    const { webSocketDebuggerUrl } = (await answer.json()) as { webSocketDebuggerUrl?: unknown };
    return typeof webSocketDebuggerUrl === 'string' ? webSocketDebuggerUrl : null;
  } catch {
    return null;
  }
}

/** Whether anything answers at the address of a socket, whatever it says. */
async function answers(address: string): Promise<boolean> {
  try {
    const signal = AbortSignal.timeout(QUITTING_MS);
    await (await fetch(address.replace(/^ws/, 'http'), { signal })).body?.cancel();
    return true;
  } catch {
    return false;
  }
}

/** Connects to a browser that was started by hand. Errors name its host only: the rest can hold a token. */
export async function connectToAddress(
  cdpUrl: string,
  timeoutMs: number,
  say: Say,
): Promise<Connection> {
  const url = URL.canParse(cdpUrl) ? new URL(cdpUrl) : null;
  if (!url?.host) throw new Error('`cdpUrl` has to be an address like http://localhost:9222.');
  const subject = `browser at ${url.host}`;

  const address = await socketAddress(url, timeoutMs);
  const socket =
    address &&
    (await knock(address, timeoutMs, () =>
      say(`The ${subject} has not answered yet. If it is asking for permission, choose Allow.`),
    ));
  if (!socket) {
    throw new Error(
      address && (await answers(address))
        ? `The ${subject} did not let HumanJS connect. If it asks for permission, try again and choose Allow.`
        : `HumanJS could not connect to a ${subject}. Check the address, and that the browser ` +
            'is open and was started with --remote-debugging-port.',
    );
  }

  try {
    const { browser, targets } = await introduce(socket, timeoutMs);
    // 'Vivaldi/8.1' from some browsers, and only the number from most.
    const name = /^[^\d/]+/.exec(browser.version())?.[0].trim();
    return { name: name || 'the browser', browser, targets };
  } catch (cause) {
    throw lostConnection(`the ${subject}`, cause);
  }
}
