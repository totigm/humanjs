/**
 * The registry of sessions behind every tool.
 *
 * One browser backs the whole MCP server (see `browser-source.ts`). Each
 * named session gets its own page and `Human` so sessions are isolated
 * (cookies, storage, viewport) without paying the cost of a separate browser
 * per session.
 *
 * The default session (`'default'`) is created lazily on first tool call
 * — clients that don't care about multi-session never see session IDs in
 * their tool args. Explicit sessions land via `human_create_session`.
 *
 * Every call that touches a session goes through {@link SessionManager.run}:
 * it keeps the calls in order, notices a session whose page is gone, and
 * collects what the agent should be told on top of the result.
 */

import { join } from 'node:path';
import type { PresetName } from '@humanjs/core';
import { type Speed, sleep } from '@humanjs/playwright';
import { ActionQueue } from './action-queue';
import { BrowserSource } from './browser-source';
import {
  type BrowserConfig,
  DEFAULT_PERSIST_DIR,
  DEFAULT_VIEWPORT,
  isMyBrowser,
  type McpEnv,
  namedProfileDir,
  type Viewport,
} from './env';
import { KEEPS_ITS_SIZE, type MyBrowserStatus } from './my-browser';
import { assertCanWrite } from './output';
import {
  describeExport,
  type ExportReport,
  type ExportTarget,
  exportRecording,
  needsVideo,
} from './recording-export';
import { shownUrl } from './redact';
import { type HumanSettings, Session, type StoppedRecording } from './session';

export const DEFAULT_SESSION_ID = 'default';

/** Public-facing view of a session. */
export interface SessionInfo {
  readonly id: string;
  /** Display name. A blend reads as `careful+distracted@0.30`. */
  readonly personality: string;
  readonly speed: Speed;
}

/** Options accepted by {@link SessionManager.create}. */
export interface CreateSessionOptions {
  readonly personality?: PresetName;
  readonly speed?: Speed;
  readonly seed?: string | number;
  readonly viewport?: Viewport;
}

/** What a call returned, plus what the agent should hear about it. */
export interface Outcome<T> {
  readonly value: T;
  readonly notes: readonly string[];
}

/**
 * A session ID's place in the registry. It exists before the session does:
 * calls that arrive while the browser is still starting wait in its queue.
 */
interface Slot {
  readonly id: string;
  readonly queue: ActionQueue;
  session: Session | null;
  /** True while the browser is being asked for a page for this session. */
  opening: boolean;
  /** The session that ended by itself, until another one takes its place. */
  lost: LostSession | null;
}

/** What the session after one that is gone takes over from it, and tells. */
interface LostSession {
  readonly reason: string;
  readonly settings: HumanSettings;
  /** None if it was a window of the user's own browser, which has the size it has. */
  readonly viewport?: Viewport;
}

/** What became of a session that was closed. */
export interface ClosedSession {
  /** The recording that was open on it, if one was. */
  readonly recording: ExportReport | null;
  /** False when the browser did not confirm in time that its page is gone. */
  readonly released: boolean;
}

/**
 * How long closing a session waits for the browser. It answers in well under
 * a second, unless it hangs, and then it may never.
 */
const RELEASE_WAIT_MS = 5000;

/** Read-only snapshot of how the browser is, and will be, obtained. */
export interface BrowserInfo {
  /** How the browser that is up was obtained; null when none is. */
  readonly running: BrowserConfig | null;
  /** How the next browser to start will be obtained. */
  readonly configured: BrowserConfig;
  readonly channel: string | null;
  /** True when what runs is not what is configured, so a restart changes it. */
  readonly pendingRestart: boolean;
  /** How it stands with the user's own browser, or null when it is not used. */
  readonly mine: MyBrowserStatus | null;
}

/**
 * Manages the named sessions on top of the shared browser. Construct once
 * at server startup; pass the same instance to every tool registration so
 * tools can resolve sessions consistently.
 */
export class SessionManager {
  readonly #env: McpEnv;
  readonly #browser: BrowserSource;
  readonly #slots = new Map<string, Slot>();
  /** Recordings on their way to disk, which outlive the session they came from. */
  readonly #writing = new Set<Promise<unknown>>();
  #shuttingDown = false;

  constructor(env: McpEnv) {
    this.#env = env;
    this.#browser = new BrowserSource(env);
  }

  /**
   * Runs `action` on a session once the calls that arrived before it are
   * done. The default session is created on first use; any other has to
   * exist, because an unknown ID is a mistake by the caller and a clear
   * error helps the agent recover.
   *
   * A session whose page is gone (the user closed the window, the browser
   * crashed) is replaced if it is the default one, with a note saying so.
   */
  run<T>(
    id: string = DEFAULT_SESSION_ID,
    action: (session: Session) => Promise<T>,
  ): Promise<Outcome<T>> {
    const slot = this.#slots.get(id) ?? (id === DEFAULT_SESSION_ID ? this.#addSlot(id) : null);
    if (slot === null) return Promise.reject(noSuchSession(id));
    return slot.queue.run(async () => {
      const notes: string[] = [];
      try {
        const session = await this.#resolve(slot, notes);
        const value = await action(session);
        return { value, notes: [...notes, ...session.takeNotes()] };
      } catch (error) {
        // A failure needs its notes more than a success does: "no such
        // element" reads very differently once you know the page is new.
        const { session } = slot;
        if (session) notes.push(...session.takeNotes());
        const ended = session?.endReason;
        if (ended) notes.push(`note: this session ended because ${ended}. ${nextStep(id)}`);
        throw withNotes(error, notes);
      }
    });
  }

  /**
   * Creates a new named session. Throws if the ID is already in use — the
   * caller (an AI agent) should close the old one first if they want to
   * recreate. An ID whose session has died counts as free.
   */
  create(id: string, options: CreateSessionOptions): Promise<Outcome<SessionInfo>> {
    const slot = this.#slots.get(id) ?? this.#addSlot(id);
    return slot.queue.run(async () => {
      const notes: string[] = [];
      if (slot.session) {
        if (!slot.session.endReason) {
          throw new Error(
            `Session "${id}" already exists. Close it first with human_close_session if you want to recreate it.`,
          );
        }
        notes.push(...recordingNotes((await this.#end(slot)).recording));
      }
      const config = this.#browser.running ?? this.#browser.configured;
      if (config.mode !== 'ephemeral' && id !== DEFAULT_SESSION_ID) {
        const why = isMyBrowser(config)
          ? "In the user's own browser HumanJS works in a single window"
          : 'With a persistent profile HumanJS drives a single shared browser';
        throw new Error(
          `${why}, so named/parallel sessions aren't available. Omit the session argument to use the default session.`,
        );
      }
      const session = await this.#open(slot, this.#settingsFrom(options), notes, options.viewport);
      return { value: toSessionInfo(session), notes };
    });
  }

  #addSlot(id: string): Slot {
    const slot: Slot = { id, queue: new ActionQueue(), session: null, opening: false, lost: null };
    if (this.#shuttingDown) slot.queue.cancel(new Error('The server is shutting down.'));
    else this.#slots.set(id, slot);
    return slot;
  }

  #settingsFrom({ personality, speed, seed }: CreateSessionOptions): HumanSettings {
    return {
      personality: personality ?? this.#env.personality,
      speed: speed ?? this.#env.speed,
      seed,
    };
  }

  /** The slot's live session: the one it has, or a new one for the default. */
  async #resolve(slot: Slot, notes: string[]): Promise<Session> {
    const previous = slot.session;
    if (previous) {
      const reason = previous.endReason;
      if (!reason) return previous;
      notes.push(...recordingNotes((await this.#end(slot)).recording));
      const { settings, page } = previous;
      slot.lost = { reason, settings, viewport: page.viewportSize() ?? undefined };
    }

    const { lost } = slot;
    if (slot.id !== DEFAULT_SESSION_ID) {
      if (!lost) throw noSuchSession(slot.id);
      throw new Error(`Session "${slot.id}" ended because ${lost.reason}. ${nextStep(slot.id)}`);
    }
    // This can take several calls, when the user has to let us in again.
    const settings = lost?.settings ?? this.#settingsFrom({});
    const session = await this.#open(slot, settings, notes, lost?.viewport);
    if (lost) {
      notes.unshift(
        `note: the browser session was restarted because ${lost.reason}. It is now at ${shownUrl(session.page.url())} and nothing from the page before is left, so navigate again.`,
      );
    }
    return session;
  }

  async #open(
    slot: Slot,
    settings: HumanSettings,
    notes: string[],
    viewport?: Viewport,
  ): Promise<Session> {
    slot.opening = true;
    try {
      const size = viewport ?? this.#env.viewport;
      const session = await this.#openPage(slot, settings, size ?? DEFAULT_VIEWPORT);
      if (size && session.opened.window) {
        const ignored = viewport ? '' : ' HUMANJS_VIEWPORT does not apply to it.';
        notes.push(`note: ${KEEPS_ITS_SIZE}${ignored}`);
      }
      return session;
    } finally {
      slot.opening = false;
    }
  }

  async #openPage(slot: Slot, settings: HumanSettings, viewport: Viewport): Promise<Session> {
    const opened = await this.#browser.open(viewport, slot.queue);
    try {
      const session = await Session.open(slot.id, opened, settings, this.#env.actionTimeoutMs);
      if (slot.queue.cancelled) {
        // Closed while it was still opening.
        session.detach();
        throw slot.queue.cancelled;
      }
      slot.session = session;
      slot.lost = null;
      return session;
    } catch (error) {
      // No slot holds this page, so nothing else would let go of it.
      await this.#browser.release(opened).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Stops the active recording and writes it to `targets`, each on its own.
   * A target that is known to be impossible fails the call with the
   * recording still running. Whatever happens to the files after that, the
   * session can record again.
   *
   * Works on a session whose page is already gone: what was captured until
   * then is still there, and this is how to keep it.
   */
  stopRecording(
    id: string = DEFAULT_SESSION_ID,
    targets: readonly ExportTarget[],
    overwrite: boolean,
  ): Promise<ExportReport> {
    const slot = this.#slots.get(id);
    if (!slot) return Promise.reject(notRecording(id));
    // Uninterrupted: the files no longer depend on the session, so closing
    // it meanwhile must not turn "saved" into "closed before it finished".
    return slot.queue.run(
      async () => {
        const { session } = slot;
        if (!session?.recording) throw notRecording(id);
        if (!session.recording.video && targets.some(({ format }) => needsVideo(format))) {
          throw new Error(
            'This recording was started with video: false, so it has no frames for .mp4, .webm or .gif. It is still running: stop it into .json, .ts or .spec.ts instead.',
          );
        }
        for (const { path } of targets) await assertCanWrite(path, overwrite);

        const stopped = session.stopRecording();
        if (!stopped) throw notRecording(id);
        try {
          return await this.#untilWritten(this.#export(stopped, targets, { overwrite }));
        } finally {
          // Fails only when the page has just gone away. The next call finds
          // that out by itself; this one is about the files.
          await session.renewHuman().catch(() => undefined);
        }
      },
      { uninterrupted: true },
    );
  }

  async #export(
    { recording, label }: StoppedRecording,
    targets: readonly ExportTarget[],
    options: { readonly overwrite?: boolean; readonly keepTimeline?: boolean },
  ): Promise<ExportReport> {
    const { outputDir } = this.#env;
    return exportRecording(await recording, targets, { outputDir, label, ...options });
  }

  /** Makes {@link shutdown} wait for `writing`. */
  #untilWritten<T>(writing: Promise<T>): Promise<T> {
    this.#writing.add(writing);
    return writing.finally(() => this.#writing.delete(writing));
  }

  /** Lists all currently-open sessions, including the default if active. */
  list(): SessionInfo[] {
    return [...this.#slots.values()].flatMap(({ session }) =>
      session && !session.endReason ? [toSessionInfo(session)] : [],
    );
  }

  /**
   * Closes a single session and frees its browser context. Null when there
   * was no such session.
   *
   * Sent in the same turn as the calls before it, closing is the last step of
   * that sequence, and waits for them. Otherwise it does not wait: an action
   * that is stuck is a reason to close a session, and whatever is still
   * running or queued on it fails saying so.
   */
  async close(id: string): Promise<ClosedSession | null> {
    const slot = this.#slots.get(id);
    if (!slot) return null;
    if (slot.session === null && slot.queue.idle) {
      slot.lost = null; // Whoever closes it knows that it is gone.
      return null;
    }
    if (!slot.queue.sentTogether) return this.#cutShort(slot);
    return slot.queue.run(async () => (slot.session ? this.#end(slot) : null), {
      uninterrupted: true,
    });
  }

  #cutShort(slot: Slot): Promise<ClosedSession> {
    this.#slots.delete(slot.id);
    slot.queue.cancel(new Error(`Session "${slot.id}" was closed before this call finished.`));
    // Only a browser that was being started for this session. A call that
    // waits for anything else says nothing about the one that is running.
    if (slot.opening) this.#browser.abandon();
    return this.#end(slot);
  }

  /**
   * Tears a slot's session down. A recording that is still open is stopped
   * and saved under a default name, so an in-progress clip isn't silently
   * dropped.
   */
  async #end(slot: Slot): Promise<ClosedSession> {
    const { session } = slot;
    if (!session) return { recording: null, released: true };
    slot.session = null;
    // The page can outlive this, when the browser is too stuck to close it.
    session.detach();
    const stopped = session.stopRecording();
    // Before any `await`, so that a call arriving now already finds the old
    // browser on its way out and waits for it. Closing does not hurt the
    // recording: its frames are on disk. It also unblocks a capture stuck on
    // a page that stopped responding.
    const released = this.#browser.release(session.opened).then(
      () => true,
      // A browser of ours is already gone then, which is what was wanted. The
      // user's is not, and neither is our window in it.
      () => !session.opened.window,
    );
    const recording = stopped && (await this.#untilWritten(this.#saveUnfinished(stopped)));
    const tooLate = sleep(RELEASE_WAIT_MS).then(() => false);
    return { recording, released: await Promise.race([released, tooLate]) };
  }

  /**
   * Saves a recording nobody stopped. The timeline comes first and is kept:
   * on shutdown the process may not live long enough for the video.
   */
  #saveUnfinished(stopped: StoppedRecording): Promise<ExportReport> {
    const path = join(this.#env.outputDir, `${stopped.label}.mp4`);
    const targets: ExportTarget[] = stopped.video ? [{ path, format: 'video' }] : [];
    return this.#export(stopped, targets, { keepTimeline: true }).catch(() => ({
      saved: [],
      failed: [],
      fallback: null,
    }));
  }

  /**
   * Closes every session and the browser, so the next action launches one in
   * the current (possibly newly-toggled) mode. Backs `human_restart_browser`.
   * Discards open pages, and waits for no action. A browser of the user is
   * never closed: only our window in it is, and the connection.
   *
   * Returns what became of the recordings that were open.
   */
  async closeAll(): Promise<readonly ExportReport[]> {
    const closing = [...this.#slots.values()].map((slot) => this.#cutShort(slot));
    const browserClosed = this.#browser.close();
    const closed = await Promise.all(closing);
    await browserClosed;
    return closed.flatMap(({ recording }) => (recording ? [recording] : []));
  }

  /**
   * {@link closeAll} for good: takes no more calls, and waits for recordings
   * that were already being written when it was asked to stop.
   */
  async shutdown(): Promise<void> {
    this.#shuttingDown = true;
    await this.closeAll();
    await Promise.allSettled(this.#writing);
  }

  /**
   * Turns on a persistent profile for subsequent browser starts (backs
   * `human_enable_persistence`). Takes effect on the next browser launch —
   * {@link closeAll} applies it to an already-running browser.
   *
   * Without a name: the folder the user configured, if they did, else the
   * default one.
   */
  enablePersistence(profile?: string): void {
    const { browser: fromEnv } = this.#env;
    if (profile !== undefined) {
      this.#browser.configure({ mode: 'persistent', userDataDir: namedProfileDir(profile) });
    } else if (fromEnv.mode === 'persistent') {
      this.#browser.configure(fromEnv);
    } else {
      this.#browser.configure({ mode: 'persistent', userDataDir: DEFAULT_PERSIST_DIR });
    }
  }

  /** Read-only snapshot of the browser configuration (backs `human_browser_info`). */
  browserInfo(): BrowserInfo {
    const { running, configured } = this.#browser;
    return {
      running,
      configured,
      channel: this.#env.channel ?? null,
      pendingRestart: running !== null && !sameBrowser(running, configured),
      mine: this.#browser.mine,
    };
  }
}

function sameBrowser(a: BrowserConfig, b: BrowserConfig): boolean {
  if (a.mode === 'persistent' && b.mode === 'persistent') return a.userDataDir === b.userDataDir;
  return a.mode === b.mode;
}

function toSessionInfo({ id, human, settings }: Session): SessionInfo {
  return { id, personality: human.personality.name, speed: settings.speed };
}

/** How to get going again after a session ended. */
function nextStep(id: string): string {
  return id === DEFAULT_SESSION_ID
    ? 'The next call starts a new one.'
    : 'Open it again with human_create_session.';
}

function noSuchSession(id: string): Error {
  return new Error(
    `Session "${id}" does not exist. Use human_create_session to create it first, or omit the session argument to use the default session.`,
  );
}

function notRecording(id: string): Error {
  return new Error(`Session "${id}" is not recording. Start one with human_start_recording first.`);
}

/** Where the recording that was open on a session that ended can be found. */
function recordingNotes(report: ExportReport | null): string[] {
  return report ? [`note: a recording was open. ${describeExport(report)}`] : [];
}

function withNotes(error: unknown, notes: readonly string[]): unknown {
  if (notes.length === 0) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new Error([message, ...notes].join('\n'), { cause: error });
}
