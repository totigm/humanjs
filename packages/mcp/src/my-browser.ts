/**
 * The connection to a browser the user has open: the one they use every day
 * (`mine`), or one they started by hand (`cdp`).
 *
 * The browser can ask them for permission every time something connects, and
 * may need them to tick a checkbox before that. So there is one connection for
 * as long as the server lives, whatever sessions come and go, and never two
 * attempts to get it at once.
 *
 * A person takes longer to decide than a tool call may take. A call stops
 * waiting after a while and says what they have to do, and the attempt goes on
 * behind it for the next one.
 */

import { connectToMyBrowser, type MyBrowser, type MyBrowserWindow } from '@humanjs/playwright';
import type { MyBrowserConfig } from './env';

/** Less than the time that common MCP clients give a call. */
const WAIT_MS = 20_000;

/** Said wherever a size is asked for that cannot be given. */
export const KEEPS_ITS_SIZE = 'This is a window of your own browser, so it keeps its size.';

/** The tool call that needs a window. */
export interface WaitingCall {
  /** When it was sent, on the clock of `performance.now()`. */
  readonly arrivedAt: number;
  /** Why nobody waits for its result any more, or null while somebody does. */
  readonly cancelled: Error | null;
}

export interface MyBrowserStatus {
  /** What people call the browser, while we are connected to it. */
  readonly name: string | null;
  /** What the user has to do for us to get in, if we are waiting for that. */
  readonly waitingFor: string | null;
}

interface Attempt {
  readonly startedAt: number;
  readonly connecting: Promise<MyBrowser>;
}

export class MyBrowserConnection {
  readonly config: MyBrowserConfig;
  #mine: MyBrowser | null = null;
  #attempt: Attempt | null = null;
  /** The last thing the attempt asked the user to do. */
  #instruction: string | null = null;
  /** False once we have left: what the attempt still brings is let go of. */
  #isWanted = false;
  /** How the last attempt ended, if it did not get in. */
  #failure: { readonly at: number; readonly error: unknown } | null = null;

  constructor(config: MyBrowserConfig) {
    this.config = config;
  }

  get isConnected(): boolean {
    return this.#connected !== null;
  }

  get status(): MyBrowserStatus {
    return {
      name: this.#connected?.name ?? null,
      waitingFor: this.#attempt && this.#isWanted ? this.#instruction : null,
    };
  }

  /** Null as well when the browser quit, or ended the connection. */
  get #connected(): MyBrowser | null {
    return this.#mine?.browser.isConnected() ? this.#mine : null;
  }

  /**
   * Opens a window, connecting first if we are not. Fails with what the user
   * has to do if they have not let us in by the time the call has to answer.
   */
  async openWindow(call: WaitingCall): Promise<MyBrowserWindow> {
    const mine = this.#connected ?? (await this.#connect(call.arrivedAt));
    // Nobody would use the window, and the user would see it come and go.
    if (call.cancelled) throw call.cancelled;
    try {
      return await mine.openWindow();
    } catch (error) {
      if (mine.browser.isConnected()) throw error;
      throw new Error(
        `HumanJS lost the connection to ${mine.name}: it was closed, or it ended the connection. The next call connects again.`,
        { cause: error },
      );
    }
  }

  /**
   * Closes our window and leaves the browser, which stays open. If the user is
   * still being asked to let us in, that is not waited for: we leave as soon as
   * they do, unless a call wants the browser again by then.
   */
  async disconnect(): Promise<void> {
    const mine = this.#connected;
    this.#isWanted = false;
    this.#mine = null;
    await mine?.disconnect();
  }

  async #connect(arrivedAt: number): Promise<MyBrowser> {
    this.#isWanted = true;
    if (!this.#attempt) {
      // The calls behind the one that failed were sent before anybody knew.
      // Each would ask the user again for what they have just refused.
      if (this.#failure && arrivedAt < this.#failure.at) throw this.#failure.error;
      this.#attempt = this.#start();
    }
    const { startedAt, connecting } = this.#attempt;

    // Counted from when the call was sent, so that calls sent together end
    // together, and the agent soon reads what the user has to do.
    const giveUpAt = Math.max(arrivedAt, startedAt) + WAIT_MS;
    let timer: NodeJS.Timeout | undefined;
    const tooLong = new Promise<never>((_, reject) => {
      const giveUp = () => reject(stillWaiting(this.#instruction));
      timer = setTimeout(giveUp, giveUpAt - performance.now());
    });
    try {
      return await Promise.race([connecting, tooLong]);
    } finally {
      clearTimeout(timer);
    }
  }

  #start(): Attempt {
    const { config } = this;
    this.#instruction = null;
    const connecting = connectToMyBrowser({
      ...(config.mode === 'cdp' ? { cdpUrl: config.cdpUrl } : { browser: config.browser }),
      // Without this it would go to stderr, where the user does not see it.
      onWaiting: (instruction) => {
        this.#instruction = instruction;
      },
    }).then(
      (mine) => {
        this.#attempt = null;
        if (this.#isWanted) this.#mine = mine;
        else mine.disconnect().catch(() => undefined);
        return mine;
      },
      (error) => {
        this.#attempt = null;
        this.#failure = { at: performance.now(), error };
        throw error;
      },
    );
    return { startedAt: performance.now(), connecting };
  }
}

function stillWaiting(instruction: string | null): Error {
  return new Error(
    instruction === null
      ? 'The browser has not answered yet. HumanJS keeps trying, and the next call goes on waiting.'
      : `${instruction}\nOnly the user can do this, so tell them, and call again when they have. ` +
          'HumanJS keeps trying meanwhile, and the next call goes on waiting.',
  );
}
