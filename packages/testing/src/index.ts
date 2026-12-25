/**
 * A Chromium that plays the browser somebody already has open, and what its
 * owner would see in it.
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

/** A question on the screen of the person, waiting for an answer. */
export interface PersonsDialog {
  /** Chooses OK, and returns what the page got. Rejects if somebody answered before. */
  accept(): Promise<unknown>;
  /** Chooses Cancel, and returns what the page got. Rejects if somebody answered before. */
  dismiss(): Promise<unknown>;
}

/** A tab as its owner sees it. */
export interface PersonsTab {
  /** The protocol's id of the tab: the `id` that {@link PersonsBrowser.tabs} lists. */
  readonly id: string;
  /** The value of a JavaScript expression in the page. Waits for it if it is a promise. */
  evaluate(expression: string): Promise<unknown>;
  /** Makes the page ask a question with `confirm()`. Returns once it is on the screen. */
  ask(question: string): Promise<PersonsDialog>;
  /**
   * Sends the page to `url` with something unsaved in it, so that it asks
   * whether to leave. Returns once that is on the screen.
   */
  leaveUnsaved(url: string): Promise<PersonsDialog>;
  /** Sends the tab a protocol command. Rejects if the browser refuses it. */
  send(method: string, params?: object): Promise<Record<string, unknown>>;
}

export interface PersonsBrowser {
  /** The temporary home folder. The browser is found there under the name 'chromium'. */
  readonly home: string;
  /** What a process needs in its environment to have that home folder. */
  readonly env: Readonly<Record<string, string>>;
  readonly cdpUrl: string;
  /** Every tab that is open, ours and theirs, in no particular order. */
  tabs(): Promise<{ readonly id: string; readonly url: string }[]>;
  /** Returns once the page has loaded. */
  openTab(url: string): Promise<PersonsTab>;
  /** Closes any tab, as the person can, and waits until it is gone. */
  closeTab(id: string): Promise<void>;
  /**
   * Makes the browser stop answering: what connects from now on waits, as it
   * does while the person decides whether to allow it.
   */
  hang(): void;
  /** Ends {@link hang}. What was asked of the browser meanwhile happens now. */
  recover(): void;
  /** Quits the browser, if it is still open, and deletes the home folder. */
  quit(): Promise<void>;
}

/** Where Playwright keeps its browsers unless told otherwise. */
function playwrightBrowsers(): string {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  const cache = process.platform === 'darwin' ? 'Library/Caches' : '.cache';
  return join(homedir(), cache, 'ms-playwright');
}

/** The port in the line that Chromium prints once it accepts connections. */
function listeningPort(chromium: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    let log = '';
    chromium.stderr?.on('data', (chunk: Buffer) => {
      log += chunk.toString();
      const port = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(log)?.[1];
      if (port) resolve(port);
    });
    chromium.once('error', reject);
    chromium.once('exit', () => reject(new Error(`Chromium ended early:\n${log}`)));
  });
}

/** An answer to a command, which has its `id`, or an event, which has a `method`. */
interface Message {
  readonly id?: number;
  readonly method?: string;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly message: string };
}

/** Speaks to one tab directly. Playwright would change the tab by connecting to it. */
async function watchTab(id: string, address: string): Promise<PersonsTab> {
  const socket = new WebSocket(address);
  const answers = new Map<number, (answer: Message) => void>();
  let onDialog = () => {};
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(String(data)) as Message;
    if (message.id !== undefined) answers.get(message.id)?.(message);
    if (message.method === 'Page.javascriptDialogOpening') onDialog();
  };
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error('Could not connect to the tab.'));
  });

  let sent = 0;
  const send: PersonsTab['send'] = async (method, params = {}) => {
    sent += 1;
    const answer = new Promise<Message>((resolve) => answers.set(sent, resolve));
    socket.send(JSON.stringify({ id: sent, method, params }));
    const { error, result = {} } = await answer;
    if (error) throw new Error(`${method}: ${error.message}`);
    return result;
  };

  // Without this a headless browser has nobody to show a dialog to, and answers it.
  await send('Page.enable');
  const evaluate: PersonsTab['evaluate'] = async (expression) => {
    const { result, exceptionDetails } = (await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })) as { result: { value?: unknown }; exceptionDetails?: { text: string } };
    if (exceptionDetails) throw new Error(`${expression}: ${exceptionDetails.text}`);
    return result.value;
  };
  /** Runs something that makes the page show a dialog. */
  const askWith = async (expression: string): Promise<PersonsDialog> => {
    const isOnScreen = new Promise<void>((resolve) => {
      onDialog = resolve;
    });
    const result = evaluate(expression);
    await isOnScreen;
    const answer = async (accept: boolean) => {
      await send('Page.handleJavaScriptDialog', { accept });
      return result;
    };
    return { accept: () => answer(true), dismiss: () => answer(false) };
  };
  return {
    id,
    send,
    evaluate,
    ask: (question) => askWith(`confirm(${JSON.stringify(question)})`),
    async leaveUnsaved(url) {
      await send('Runtime.evaluate', {
        expression: `addEventListener('beforeunload', (event) => event.preventDefault())`,
        // A page may only ask this once somebody has done something in it.
        userGesture: true,
      });
      return askWith(`void (location.href = ${JSON.stringify(url)})`);
    },
  };
}

/**
 * Starts the Chromium at `executablePath` the way a person would, with one
 * empty tab. `switches` are added to its command line.
 */
export async function openPersonsBrowser(
  executablePath: string,
  switches: readonly string[] = [],
): Promise<PersonsBrowser> {
  // By its real path: macOS keeps its temporary folder behind a link.
  const home = await realpath(await mkdtemp(join(tmpdir(), 'humanjs-person-')));
  const settings = join(home, '.config');
  const profile =
    process.platform === 'darwin'
      ? join(home, 'Library', 'Application Support', 'Chromium')
      : join(settings, 'chromium');
  await mkdir(profile, { recursive: true });

  const chromium = spawn(
    executablePath,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      // Nobody speaks over it. It ends with this process, whatever ends that, and
      // then the browser quits too.
      '--remote-debugging-pipe',
      '--no-first-run',
      '--no-sandbox',
      '--use-mock-keychain',
      // On a busy machine the tabs behind another one would get no time to run.
      '--disable-renderer-backgrounding',
      `--user-data-dir=${profile}`,
      ...switches,
      'about:blank',
    ],
    // In a process group of its own, to be able to end all of it.
    { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], detached: true },
  );
  const exited = new Promise((resolve) => chromium.once('exit', resolve));
  // Its helper processes go on for a moment, and would create the profile
  // again. This comes once they are gone too.
  const allEnded = new Promise((resolve) => chromium.once('close', resolve));
  let isHanging = false;
  const end = async () => {
    if (!isHanging) {
      chromium.kill();
      await Promise.race([exited, allEnded]);
    }
    // A helper that was only starting would wait for the browser that is gone.
    try {
      if (chromium.pid) process.kill(-chromium.pid, 'SIGKILL');
    } catch {
      // Nothing is left of it.
    }
    await allEnded;
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  let ending: Promise<void> | undefined;
  const quit = () => {
    ending ??= end();
    return ending;
  };

  try {
    const cdpUrl = `http://127.0.0.1:${await listeningPort(chromium)}`;
    // Where it says so to whoever looks for it. It comes a moment after the port.
    while (!existsSync(join(profile, 'DevToolsActivePort'))) await sleep(20);
    const tabs: PersonsBrowser['tabs'] = async () => {
      const targets = (await (await fetch(`${cdpUrl}/json/list`)).json()) as {
        id: string;
        type: string;
        url: string;
      }[];
      return targets.filter(({ type }) => type === 'page').map(({ id, url }) => ({ id, url }));
    };
    // It accepts connections before it has opened the tab that it starts with.
    while ((await tabs()).length === 0) await sleep(20);
    return {
      home,
      env: {
        HOME: home,
        XDG_CONFIG_HOME: settings,
        PLAYWRIGHT_BROWSERS_PATH: playwrightBrowsers(),
      },
      cdpUrl,
      tabs,
      async openTab(url) {
        const response = await fetch(`${cdpUrl}/json/new?${encodeURIComponent(url)}`, {
          method: 'PUT',
        });
        const target = (await response.json()) as { id: string; webSocketDebuggerUrl: string };
        const tab = await watchTab(target.id, target.webSocketDebuggerUrl);
        // Until then it is an empty page, and what is asked of that one gets lost.
        const isLoaded = `document.readyState === 'complete' && ${url === 'about:blank'} === (location.href === 'about:blank')`;
        while (!(await tab.evaluate(isLoaded).catch(() => false))) await sleep(20);
        return tab;
      },
      async closeTab(id) {
        await fetch(`${cdpUrl}/json/close/${id}`);
        while ((await tabs()).some((tab) => tab.id === id)) await sleep(20);
      },
      hang() {
        isHanging = chromium.kill('SIGSTOP');
      },
      recover() {
        chromium.kill('SIGCONT');
        isHanging = false;
      },
      quit,
    };
  } catch (error) {
    await quit();
    throw error;
  }
}
