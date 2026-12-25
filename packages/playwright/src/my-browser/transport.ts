import type { WebSocket } from 'ws';
import { within } from './within';

/**
 * What is between Playwright and the browser of the person.
 *
 * The browser tells whoever connects about every tab, and Playwright takes them
 * all as its own: it waits for them, answers their dialogs, and what is set on
 * a context applies to them. So Playwright is told about ours only: a window we
 * opened, and what was opened from it.
 *
 * Of any other tab nothing is looked at but its id and who opened it, and it is
 * let go at once.
 */

/** Requests of our own count from here. Playwright counts its own from 1. */
const FIRST_REQUEST = 1_000_000_000;

const CLOSE_WINDOW_TIMEOUT_MS = 10_000;

interface Message {
  readonly id?: number;
  readonly method?: string;
  readonly sessionId?: string;
  readonly params?: object;
  readonly result?: object;
  readonly error?: { readonly message: string };
}

/**
 * What the browser connects us to. All of it waits for us before it starts, so
 * this leaves out the service workers, which a site shares between the tabs of
 * the person and ours: Playwright leaves them without letting them start.
 */
const ONLY_TABS = [{ type: 'page' }];
const INSIDE_A_TAB = [
  { type: 'service_worker', exclude: true },
  // The rest is what the browser does when nobody says anything.
  { type: 'browser', exclude: true },
  { type: 'tab', exclude: true },
  {},
];

/** The browser connected us to a target: a tab, or itself. */
interface Attached {
  readonly params: {
    readonly sessionId: string;
    /** A new tab does nothing until it is told to go on. */
    readonly waitingForDebugger: boolean;
    readonly targetInfo: {
      readonly targetId: string;
      readonly type: string;
      readonly openerId?: string;
    };
  };
}

interface Detached {
  readonly params: { readonly sessionId: string; readonly targetId: string };
}

/** Tabs that close together: the one we opened, and what was opened from it. */
export class OurWindow {
  isClosing = false;
  /** Resolves once the browser has opened it, or has not. */
  isSettled: Promise<unknown> = Promise.resolve();
  /** The target of each tab that is open, by its session. */
  readonly tabs = new Map<string, string>();
  readonly #onEmpty: (() => void)[] = [];

  /** Resolves once no tab is left, also when that is because the browser is gone. */
  whenEmpty(): Promise<void> {
    if (this.tabs.size === 0) return Promise.resolve();
    return new Promise((resolve) => this.#onEmpty.push(resolve));
  }

  remove(sessionId: string): void {
    this.tabs.delete(sessionId);
    if (this.tabs.size === 0) for (const resolve of this.#onEmpty.splice(0)) resolve();
  }
}

/** A transport for Playwright's `connectOverCDP`, over a socket that is open. */
export class OurTargets {
  // Playwright sets both.
  onmessage?: (message: object) => void;
  onclose?: () => void;

  /** Whether we are ending the connection. No window opens any more. */
  isLeaving = false;
  #left: Promise<void> | undefined;

  readonly #socket: WebSocket;
  readonly #isClosed: Promise<void>;
  /** Who waits for the answer to each request of ours. */
  readonly #requests = new Map<
    number,
    { resolve: (result: object) => void; reject: (error: Error) => void }
  >();
  #lastRequest = FIRST_REQUEST;

  /** By target. Those that closed stay, because a tab they opened can still turn up. */
  readonly #windows = new Map<string, OurWindow>();
  /** Windows the browser has not given a target for yet. */
  readonly #opening = new Set<OurWindow>();
  /** Tabs that turned up meanwhile, and can be the one of such a window. */
  #held: Attached[] = [];
  /** Sessions we are leaving. */
  readonly #strangers = new Set<string>();

  constructor(socket: WebSocket) {
    this.#socket = socket;
    this.#isClosed = new Promise((resolve) => {
      socket.once('close', () => {
        this.#end();
        resolve();
      });
    });
    socket.on('message', (data) => {
      try {
        this.#receive(JSON.parse(String(data)));
      } catch {
        this.#socket.close(); // It is not a browser, or not one that Playwright can work with.
      }
    });
  }

  get isOpen(): boolean {
    return this.#socket.readyState === this.#socket.OPEN;
  }

  /** The window that a target belongs to, if it is ours. */
  windowOf(targetId: string): OurWindow | undefined {
    return this.#windows.get(targetId);
  }

  /** Called by Playwright. */
  send(message: object): void {
    const { id, method, params, sessionId } = message as Message;
    if (!this.isOpen) {
      // It may have closed before Playwright listened, which would wait for an answer.
      queueMicrotask(() => this.onclose?.());
    } else if (method === 'Target.createTarget' && !sessionId) {
      // Somebody called `context.newPage()`. That is ours as well.
      this.open(new OurWindow(), params).then(
        (result) => this.onmessage?.({ id, result }),
        ({ message }: Error) => this.onmessage?.({ id, error: { message } }),
      );
    } else if (method === 'Target.setAutoAttach') {
      // Playwright hears of its pages without a session, so there the filter is always
      // ours. It never sets one itself: one that comes with a session is from a script
      // that opened that session, and only that script hears of what it finds.
      const filtered = sessionId
        ? { filter: INSIDE_A_TAB, ...params }
        : { ...params, filter: ONLY_TABS };
      this.#socket.send(JSON.stringify({ ...message, params: filtered }));
    } else {
      this.#socket.send(JSON.stringify(message));
    }
  }

  /**
   * Closes our windows and then the connection. Playwright calls it for
   * `browser.close()`, and for `close()` of the context too. Resolves once the
   * connection is gone, whatever the browser does.
   */
  close(): Promise<void> {
    this.#left ??= this.#leave();
    return this.#left;
  }

  async #leave(): Promise<void> {
    this.isLeaving = true;
    const windows = new Set([...this.#opening, ...this.#windows.values()]);
    // A browser that hangs closes nothing, and that is no reason to stay.
    await Promise.allSettled([...windows].map((window) => this.closeWindow(window)));
    this.#socket.close();
    await this.#isClosed;
  }

  /** Opens the first tab of a window. Playwright knows about it when this resolves. */
  open(window: OurWindow, params: object = {}): Promise<{ targetId: string }> {
    const opening = this.#open(window, { url: 'about:blank', ...params, newWindow: true });
    window.isSettled = opening.catch(() => undefined);
    return opening;
  }

  async #open(window: OurWindow, params: object): Promise<{ targetId: string }> {
    // It would stay behind: only those there were at that moment are closed.
    if (this.isLeaving) throw new Error('The connection is closing.');
    this.#opening.add(window);
    try {
      const result = (await this.#ask('Target.createTarget', params)) as { targetId: string };
      this.#windows.set(result.targetId, window);
      return result;
    } finally {
      // Whatever came of it, the tabs that turned up meanwhile wait no longer.
      this.#opening.delete(window);
      for (const message of this.#held.splice(0)) this.#sort(message);
    }
  }

  /**
   * Closes every tab of a window, and those that they still open meanwhile.
   * Rejects if that takes the browser too long.
   */
  closeWindow(window: OurWindow): Promise<void> {
    return within(CLOSE_WINDOW_TIMEOUT_MS, this.#closeTabs(window));
  }

  async #closeTabs(window: OurWindow): Promise<void> {
    window.isClosing = true;
    await window.isSettled;
    // Also a tab that the browser never told about. For one that is closed it does nothing.
    for (const [targetId, owner] of this.#windows) {
      if (owner === window) this.#tell('Target.closeTarget', { targetId });
    }
    await window.whenEmpty();
  }

  /** Sends a request that nobody waits for. */
  #tell(method: string, params: object, sessionId?: string): number {
    this.#lastRequest += 1;
    this.#socket.send(JSON.stringify({ id: this.#lastRequest, method, params, sessionId }));
    return this.#lastRequest;
  }

  /** Sends a request. Rejects if the browser refuses it, or goes before it answers. */
  #ask(method: string, params: object): Promise<object> {
    return new Promise((resolve, reject) => {
      if (!this.isOpen) throw new Error('The connection is closed.');
      this.#requests.set(this.#tell(method, params), { resolve, reject });
    });
  }

  #receive(message: Message): void {
    const { id = 0, method, sessionId } = message;
    if (sessionId && this.#strangers.has(sessionId)) {
      // It goes on now, which is all it was asked for.
      if (id > FIRST_REQUEST) this.#tell('Target.detachFromTarget', { sessionId });
    } else if (id > FIRST_REQUEST) {
      const request = this.#requests.get(id);
      this.#requests.delete(id);
      if (message.error) request?.reject(new Error(message.error.message));
      else request?.resolve(message.result ?? {});
    } else if (sessionId) {
      // What is inside a tab of ours, such as a frame, is ours too.
      this.onmessage?.(message);
    } else if (method === 'Target.attachedToTarget') {
      this.#sort(message as Attached);
    } else if (method === 'Target.detachedFromTarget') {
      this.#forget(message as Detached);
    } else {
      this.onmessage?.(message);
    }
  }

  /** Finds out whose a target is. */
  #sort(message: Attached): void {
    const { targetId, type, openerId = '' } = message.params.targetInfo;
    if (type === 'browser') {
      // Not a tab: Playwright asked for it, to open a session of its own.
      this.onmessage?.(message);
      return;
    }
    const window = this.#windows.get(targetId) ?? this.#windows.get(openerId);
    if (window) {
      this.#handOver(message, window);
    } else if (this.#opening.size > 0 && type === 'page' && !openerId) {
      // It turns up before the answer to the request to open it.
      this.#held.push(message);
    } else {
      this.#letGo(message);
    }
  }

  #handOver(message: Attached, window: OurWindow): void {
    const { sessionId, targetInfo } = message.params;
    this.#windows.set(targetInfo.targetId, window);
    window.tabs.set(sessionId, targetInfo.targetId);
    // A page that is covered by another window stops drawing, and then clicks
    // wait for it forever. This lasts as long as the session.
    this.#tell('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
    this.onmessage?.(message);
    if (window.isClosing) this.#tell('Target.closeTarget', { targetId: targetInfo.targetId });
  }

  #letGo({ params: { sessionId, waitingForDebugger } }: Attached): void {
    this.#strangers.add(sessionId);
    // Not before it says that it goes on, or it might not.
    if (waitingForDebugger) this.#tell('Runtime.runIfWaitingForDebugger', {}, sessionId);
    else this.#tell('Target.detachFromTarget', { sessionId });
  }

  #forget(message: Detached): void {
    const { sessionId, targetId } = message.params;
    if (this.#strangers.delete(sessionId)) return;
    const held = this.#held.findIndex(({ params }) => params.sessionId === sessionId);
    if (held >= 0) {
      this.#held.splice(held, 1);
      return;
    }
    this.#windows.get(targetId)?.remove(sessionId);
    this.onmessage?.(message);
  }

  #end(): void {
    const requests = [...this.#requests.values()];
    this.#requests.clear();
    for (const { reject } of requests) reject(new Error('The connection is closed.'));
    for (const window of this.#windows.values()) {
      for (const sessionId of [...window.tabs.keys()]) window.remove(sessionId);
    }
    this.#held = [];
    this.onclose?.();
  }
}
