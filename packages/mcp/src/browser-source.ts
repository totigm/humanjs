/**
 * Where a session's page comes from.
 *
 * One browser backs the whole server, obtained in one of three ways: a
 * throwaway one HumanJS launches (`ephemeral`), one it launches on a saved
 * profile (`persistent`), or one the user started and HumanJS attaches to
 * (`cdp`). This module starts it once, notices when it dies, and is the only
 * place that decides what may be closed. A browser the user started never is;
 * letting go of it means disconnecting.
 */

import { installMouseHelper } from '@humanjs/playwright';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import type { BrowserConfig, McpEnv } from './env';
import { withBrowserInstall } from './install-chromium';
import { hostOf, hostsIn } from './redact';

export type BrowserMode = BrowserConfig['mode'];

/** A page handed to a session, with what is needed to let go of it later. */
export interface OpenPage {
  readonly mode: BrowserMode;
  readonly context: BrowserContext;
  readonly page: Page;
}

interface Viewport {
  readonly width: number;
  readonly height: number;
}

/** A browser that is up, tagged with the configuration it was started with. */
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
  }

  /** How the next browser to start will be obtained. */
  get configured(): BrowserConfig {
    return this.#override ?? this.#env.browser;
  }

  /** How the browser that is up now was obtained, or null when none is. */
  get running(): BrowserConfig | null {
    return this.#running?.config ?? null;
  }

  /** Configures the next browser start. Does not touch one that is running. */
  configure(config: BrowserConfig): void {
    this.#override = config;
  }

  /**
   * Opens a page for a session, starting the browser if none is up:
   *
   * - `cdp`: the attached browser's existing context and page (the user's
   *   real session); a new one only if there is none.
   * - `persistent`: the single persistent context, reusing its page.
   * - `ephemeral`: a fresh isolated context and page per session.
   *
   * The visible cursor overlay is installed on the context in every mode,
   * before the page exists where that is possible, so pages opened later
   * show the cursor too.
   */
  async open(viewport: Viewport): Promise<OpenPage> {
    const running = await this.#ensure(viewport);
    const { mode } = running.config;
    if ('context' in running) {
      const { context } = running;
      return { mode, context, page: context.pages()[0] ?? (await context.newPage()) };
    }
    const { browser } = running;
    if (mode === 'cdp') {
      const context = browser.contexts()[0] ?? (await browser.newContext());
      await installMouseHelper(context);
      return { mode, context, page: context.pages()[0] ?? (await context.newPage()) };
    }
    const context = await browser.newContext({ viewport });
    await installMouseHelper(context);
    return { mode, context, page: await context.newPage() };
  }

  /**
   * Lets go of a page, and with that stops whatever is still acting on it.
   *
   * An ephemeral context is ours to close. The other modes have one page and
   * one session per browser, so this lets go of the browser: a persistent one
   * is shut down, and an attached one is disconnected from. The page of an
   * attached browser stays open, so without that an action nobody waits for
   * any more would go on typing and clicking in the user's tab.
   */
  async release({ mode, context }: OpenPage): Promise<void> {
    if (mode === 'ephemeral') return context.close();
    // By now another browser may be up, for another session.
    if (this.#running && owns(this.#running, context)) await this.close();
  }

  /**
   * Gives up on a page that {@link open} has not handed over yet. Except for
   * an ephemeral browser, which is shared and stays, the browser belongs to
   * whoever asked for the page. So it is let go of right away: the next
   * caller gets one of its own, not this one while it is being closed.
   */
  abandon(): void {
    const { mode } = this.running ?? this.configured;
    if (mode !== 'ephemeral') this.close().catch(() => undefined);
  }

  /**
   * Closes the browser, or disconnects from one that is not ours. The next
   * {@link open} starts one from {@link configured}.
   *
   * Does not wait for a launch that is still in progress, which may be the
   * very thing that is stuck; that browser is closed when it comes up.
   */
  close(): Promise<void> {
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
    if (config.mode === 'cdp') {
      return this.#watch({ config, browser: await attach(config.cdpUrl) });
    }

    const { headless, channel, autoInstall } = this.#env;
    const options = { headless, channel, ...LEAVE_SIGNALS_TO_US };
    if (config.mode === 'ephemeral') {
      const browser = await withBrowserInstall(autoInstall, () => chromium.launch(options));
      return this.#watch({ config, browser });
    }
    const context = await withBrowserInstall(autoInstall, () =>
      chromium.launchPersistentContext(config.userDataDir, { ...options, viewport }),
    );
    const running = this.#watch({ config, context });
    await installMouseHelper(context);
    return running;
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

async function attach(cdpUrl: string): Promise<Browser> {
  try {
    return await chromium.connectOverCDP(cdpUrl);
  } catch (error) {
    // Playwright's message repeats the address, and may add the one it was
    // redirected to. Both can hold an access token.
    const message = hostsIn(error instanceof Error ? error.message : String(error));
    throw new Error(
      `Could not attach to a browser at ${hostOf(cdpUrl)} (HUMANJS_CDP_URL). Start your browser with ` +
        `--remote-debugging-port and a matching URL, then retry. (${message})`,
    );
  }
}

/** Whether `context` is one of this browser's. */
function owns(running: RunningBrowser, context: BrowserContext): boolean {
  return 'context' in running ? running.context === context : running.browser === context.browser();
}

/**
 * Closes a browser we started. For one we attached to over CDP, the same call
 * only ends the connection: the browser and its tabs stay as they are.
 */
function shutDown(running: RunningBrowser): Promise<void> {
  return 'context' in running ? running.context.close() : running.browser.close();
}
