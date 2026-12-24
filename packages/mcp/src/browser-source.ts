/**
 * Where a session's page comes from.
 *
 * One browser backs the whole server: a throwaway one HumanJS launches
 * (`ephemeral`), one it launches on a saved profile (`persistent`), or one the
 * user has open (`mine` and `cdp`), where it only has a window. This module
 * starts it once, notices when it dies, and is the only place that decides what
 * may be closed. A browser of the user never is: we close our window, and leave.
 */

import { installMouseHelper, type MyBrowserWindow } from '@humanjs/playwright';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { type BrowserConfig, isMyBrowser, type McpEnv, type Viewport } from './env';
import { withBrowserInstall } from './install-chromium';
import { MyBrowserConnection, type MyBrowserStatus, type WaitingCall } from './my-browser';

export type BrowserMode = BrowserConfig['mode'];

/** A page handed to a session, with what is needed to let go of it later. */
export interface OpenPage {
  readonly mode: BrowserMode;
  readonly context: BrowserContext;
  readonly page: Page;
  /** Set in a browser of the user, where only this closes what is ours. */
  readonly window?: MyBrowserWindow;
}

/** A browser that we launched, tagged with the configuration it was started with. */
type RunningBrowser = { readonly config: BrowserConfig } & (
  | { readonly browser: Browser }
  // A persistent profile is one context; Playwright hands out no browser for it.
  | { readonly context: BrowserContext }
);

/**
 * Playwright's own signal handlers close the browser and exit the process
 * at once. The server has work to do first (an open recording to write), so
 * it handles the signals itself; see `index.ts`.
 */
const LEAVE_SIGNALS_TO_US = {
  handleSIGINT: false,
  handleSIGTERM: false,
  handleSIGHUP: false,
} as const;

export class BrowserSource {
  readonly #env: McpEnv;
  /** Only the environment turns this on: whose browser we use is not the agent's to decide. */
  readonly #mine: MyBrowserConnection | null;
  /** Set at runtime by `human_enable_persistence`; wins over the environment. */
  #override: BrowserConfig | null = null;
  #running: RunningBrowser | null = null;
  /** The launch in progress, shared by every caller that arrives meanwhile. */
  #starting: Promise<RunningBrowser> | null = null;
  /**
   * Settles once every browser we were asked to close is gone. A launch
   * waits for it: two browsers cannot use one profile folder at a time.
   */
  #stopping: Promise<unknown> = Promise.resolve();
  /** Browsers that exited, crashed, or were closed by their user. */
  readonly #gone = new WeakSet<RunningBrowser>();

  constructor(env: McpEnv) {
    this.#env = env;
    this.#mine = isMyBrowser(env.browser) ? new MyBrowserConnection(env.browser) : null;
  }

  /** How the next browser to start will be obtained. */
  get configured(): BrowserConfig {
    return this.#override ?? this.#env.browser;
  }

  /** How the browser that is up now was obtained, or null when none is. */
  get running(): BrowserConfig | null {
    if (this.#mine?.isConnected) return this.#mine.config;
    return this.#running?.config ?? null;
  }

  /** How it stands with the user's own browser, or null when it is not used. */
  get mine(): MyBrowserStatus | null {
    return this.#mine?.status ?? null;
  }

  /** Configures the next browser start. Does not touch one that is running. */
  configure(config: BrowserConfig): void {
    this.#override = config;
    // The user could still let us in after a call gave up waiting for it, and
    // the next one would work in their browser after all.
    if (!this.#mine?.isConnected) this.#mine?.disconnect();
  }

  /**
   * Opens a page for a session, starting the browser if none is up:
   *
   * - `mine` and `cdp`: a window of our own, which keeps the size it gets.
   * - `persistent`: the single persistent context, reusing its page.
   * - `ephemeral`: a fresh isolated context and page per session.
   *
   * The visible cursor overlay is installed on the context in every mode,
   * before the page exists, so pages opened later show the cursor too.
   */
  async open(viewport: Viewport, call: WaitingCall): Promise<OpenPage> {
    const { mode } = this.running ?? this.configured;
    if (mode === this.#mine?.config.mode) {
      const window = await this.#mine.openWindow(call);
      return { mode, context: window.page.context(), page: window.page, window };
    }
    return this.#openInLaunched(viewport);
  }

  async #openInLaunched(viewport: Viewport): Promise<OpenPage> {
    const running = await this.#ensure(viewport);
    const { mode } = running.config;
    if ('context' in running) {
      const { context } = running;
      return { mode, context, page: context.pages()[0] ?? (await context.newPage()) };
    }
    const { browser } = running;
    const context = await browser.newContext({ viewport });
    await installMouseHelper(context);
    return { mode, context, page: await context.newPage() };
  }

  /**
   * Lets go of a page, and with that stops whatever is still acting on it.
   *
   * An ephemeral context and a window in the user's browser are closed, and
   * the browser stays for the next session: connecting to the user's again
   * would ask them for permission again. A persistent browser has one page and
   * one session, so it is shut down.
   */
  async release({ mode, context, window }: OpenPage): Promise<void> {
    if (window) return window.close();
    if (mode === 'ephemeral') return context.close();
    // By now another browser may be up, for another session.
    if (this.#running && owns(this.#running, context)) await this.#closeLaunched();
  }

  /**
   * Gives up on a page that {@link open} has not handed over yet. A persistent
   * browser belongs to whoever asked for the page, so it is let go of right
   * away: the next caller gets one of its own, not this one while it is being
   * closed. The others are for every session and stay, and so does the request
   * to the user to let us into theirs.
   */
  abandon(): void {
    const { mode } = this.running ?? this.configured;
    if (mode === 'persistent') this.#closeLaunched().catch(() => undefined);
  }

  /**
   * Closes the browser, or our window in one of the user and the connection to
   * it. The next {@link open} starts one from {@link configured}. Never fails:
   * what cannot be closed is gone, or hangs.
   */
  async close(): Promise<void> {
    await Promise.allSettled([this.#closeLaunched(), this.#mine?.disconnect()]);
  }

  /**
   * Closes the browser that we launched, if there is one. Does not wait for a
   * launch that is still in progress, which may be the very thing that is
   * stuck; that browser is closed when it comes up.
   */
  #closeLaunched(): Promise<void> {
    const running = this.#running;
    const starting = this.#starting;
    this.#running = null;
    this.#starting = null;
    const closed = running ? shutDown(running) : Promise.resolve();
    const abandoned = starting?.then(shutDown);
    this.#stopping = Promise.allSettled([this.#stopping, closed, abandoned]);
    return closed;
  }

  #ensure(viewport: Viewport): Promise<RunningBrowser> {
    if (this.#running) return Promise.resolve(this.#running);
    if (this.#starting) return this.#starting;
    const starting: Promise<RunningBrowser> = this.#launch(viewport).then(
      (running) => {
        // Not ours any more if `close()` gave up on this launch meanwhile.
        if (this.#starting === starting) {
          this.#starting = null;
          if (!this.#gone.has(running)) this.#running = running;
        }
        return running;
      },
      (error) => {
        if (this.#starting === starting) this.#starting = null;
        throw error;
      },
    );
    this.#starting = starting;
    return starting;
  }

  async #launch(viewport: Viewport): Promise<RunningBrowser> {
    await this.#stopping;
    const config = this.configured;
    const { headless, channel, autoInstall } = this.#env;
    const options = { headless, channel, ...LEAVE_SIGNALS_TO_US };
    if (config.mode === 'persistent') {
      const context = await withBrowserInstall(autoInstall, () =>
        chromium.launchPersistentContext(config.userDataDir, { ...options, viewport }),
      );
      const running = this.#watch({ config, context });
      await installMouseHelper(context);
      return running;
    }
    const browser = await withBrowserInstall(autoInstall, () => chromium.launch(options));
    return this.#watch({ config, browser });
  }

  /** Forgets the browser as soon as it is gone, so the next call starts another. */
  #watch(running: RunningBrowser): RunningBrowser {
    const forget = () => {
      this.#gone.add(running);
      if (this.#running === running) this.#running = null;
    };
    if ('context' in running) running.context.on('close', forget);
    else running.browser.on('disconnected', forget);
    return running;
  }
}

/** Whether `context` is one of this browser's. */
function owns(running: RunningBrowser, context: BrowserContext): boolean {
  return 'context' in running ? running.context === context : running.browser === context.browser();
}

function shutDown(running: RunningBrowser): Promise<void> {
  return 'context' in running ? running.context.close() : running.browser.close();
}
