/**
 * One browser session: a page, the `Human` that acts on it, and the
 * recording that may be running over both.
 *
 * Nothing here knows about other sessions, or about the order calls arrive
 * in; that is `session-manager.ts`.
 */

import type { PersonalityConfig } from '@humanjs/core';
import {
  createHuman,
  describeTargetShifts,
  type Human,
  type HumanPlugin,
  type Recording,
  type RecordingQuality,
  type Speed,
  sleep,
} from '@humanjs/playwright';
import type { Page } from 'playwright';
import type { OpenPage } from './browser-source';
import { attachObservers, type SessionObservers } from './observability';
import { defaultLabel } from './recording-export';
import { shownUrl } from './redact';
import { untilNoPicture } from './screenshot';

/**
 * What a session's `Human` is built from. Kept whole because the `Human` is
 * rebuilt during a session's life (a recording is single-use, speed is fixed
 * at creation), and a personality cannot be recovered from its name: a blend
 * is not one of the presets.
 */
export interface HumanSettings {
  readonly personality: PersonalityConfig;
  readonly speed: Speed;
  /** Every `Human` built from it starts the same sequence over. */
  readonly seed?: string | number;
}

/** Options accepted by {@link Session.startRecording}. */
export interface StartRecordingOptions {
  readonly name?: string;
  readonly video?: boolean;
  readonly quality?: RecordingQuality;
}

/**
 * Open-recording state held on a session. `human.record(fn)` is
 * callback-based, but MCP actions arrive as independent tool calls — so we
 * keep the callback alive by having it await `stop()`'s signal. Capture
 * (frames + timeline) runs the whole time; `done` resolves with the
 * finished `Recording` once `stop()` fires.
 */
interface OpenRecording {
  /** File name, without extension, for a recording nobody gets to name. */
  readonly label: string;
  /** Whether video frames are being captured (false = timeline-only). */
  readonly video: boolean;
  readonly stop: () => void;
  readonly done: Promise<Recording>;
}

/** A recording that was just stopped. */
export interface StoppedRecording {
  readonly label: string;
  readonly video: boolean;
  readonly recording: Promise<Recording>;
}

export class Session {
  readonly id: string;
  readonly page: Page;
  /** Console + network buffers, filled by page listeners from creation on. */
  readonly observers: SessionObservers;
  /** Page, context and browser mode, as needed to let go of them. */
  readonly opened: OpenPage;
  #human: Human;
  #settings: HumanSettings;
  #recording: OpenRecording | null = null;
  readonly #notes: string[];
  /** Tabs the page opened since the notes were last taken. */
  readonly #newTabs: Page[] = [];
  #onNewTab: (() => void) | null = null;

  private constructor(
    id: string,
    opened: OpenPage,
    human: Human,
    settings: HumanSettings,
    notes: string[],
  ) {
    this.id = id;
    this.opened = opened;
    this.page = opened.page;
    this.#human = human;
    this.#settings = settings;
    this.#notes = notes;
    // From the start, so the very first navigation is already observed — a
    // console error thrown on the first page load is exactly the kind worth
    // catching.
    this.observers = attachObservers(opened.page);
    opened.page.on('popup', this.#noticeTab);
  }

  /** Stops listening to the page, which may outlive the session. */
  detach(): void {
    this.observers.detach();
    this.page.off('popup', this.#noticeTab);
  }

  readonly #noticeTab = (tab: Page): void => {
    this.#newTabs.push(tab);
    this.#onNewTab?.();
  };

  static async open(
    id: string,
    opened: OpenPage,
    settings: HumanSettings,
    actionTimeoutMs: number,
  ): Promise<Session> {
    // Actions fail fast enough for an agent to act on the reason; loading a
    // page legitimately takes longer than finding a button on it.
    opened.page.setDefaultTimeout(actionTimeoutMs);
    opened.page.setDefaultNavigationTimeout(navigationTimeoutMs(actionTimeoutMs));
    const notes: string[] = [];
    const human = await createHumanFor(opened.page, settings, notes);
    return new Session(id, opened, human, settings, notes);
  }

  get human(): Human {
    return this.#human;
  }

  get settings(): HumanSettings {
    return this.#settings;
  }

  /** The recording that is running, if one is. */
  get recording(): { readonly video: boolean } | null {
    return this.#recording;
  }

  /** Why this session can no longer be used, as a clause, or null if it can. */
  get endReason(): string | null {
    if (this.observers.crashed) return 'its page crashed';
    if (!this.page.isClosed()) return null;
    return this.page.context().browser()?.isConnected() === false
      ? 'the browser was closed'
      : 'its tab was closed';
  }

  /**
   * Hands over what happened that a one-line result would hide: a target
   * that moved while the cursor was on its way to it, a tab the page opened.
   */
  takeNotes(): string[] {
    // The address is read now because a tab often opens blank and only then
    // goes where it was going.
    const tabs = this.#newTabs.splice(0).map((tab) => newTabNote(tab.url()));
    return [...this.#notes.splice(0), ...tabs];
  }

  /**
   * Gives a tab that the last action may have opened a moment to show up, so
   * that it is reported on that action and not on the next one. The browser
   * announces it shortly after the click that opened it has returned.
   */
  async waitForNewTab(): Promise<void> {
    if (this.#newTabs.length > 0) return;
    const opened = new Promise<void>((resolve) => {
      this.#onNewTab = resolve;
    });
    await Promise.race([opened, sleep(NEW_TAB_GRACE_MS)]);
    this.#onNewTab = null;
  }

  /**
   * Changes the personality or the pace. Both are fixed when a `Human` is
   * created, so this makes a new one; the page, its cookies and its scroll
   * position are untouched.
   *
   * Refused during a recording, which holds the *old* `Human`'s `record()`
   * call open: with a new one in place, later actions would silently stop
   * being captured.
   */
  async configure(change: Partial<HumanSettings>): Promise<void> {
    if (this.#recording) {
      throw new Error(
        `Cannot change personality or speed while session "${this.id}" is recording. Stop the recording first with human_stop_recording.`,
      );
    }
    const settings = { ...this.#settings, ...change };
    this.#human = await createHumanFor(this.page, settings, this.#notes, this.#human);
    this.#settings = settings;
  }

  /**
   * Starts a recording. Holds `human.record()` open across tool calls by
   * awaiting an internal stop-signal — capture (frames + action timeline)
   * runs until {@link stopRecording} fires it.
   *
   * Settles when capture is running, so that the action after this one is in
   * the recording from its first frame, and so that a recording that cannot
   * start fails here and not when it is stopped.
   */
  async startRecording(options: StartRecordingOptions): Promise<void> {
    if (this.#recording) {
      throw new Error(
        `Session "${this.id}" is already recording. Stop it first with human_stop_recording.`,
      );
    }
    const video = options.video ?? true;
    if (video) await untilNoPicture(this.page);
    let stop!: () => void;
    const signal = new Promise<void>((resolve) => {
      stop = resolve;
    });
    let done!: Promise<Recording>;
    await new Promise<void>((started, failed) => {
      done = this.#human.record(
        { name: options.name, video, quality: options.quality ?? 'high' },
        () => {
          started();
          return signal;
        },
      );
      done.catch(failed);
    });
    this.#recording = { label: defaultLabel(options.name, Date.now()), video, stop, done };
  }

  /** Stops the recording that is running and hands it over. Null if none is. */
  stopRecording(): StoppedRecording | null {
    if (!this.#recording) return null;
    const { label, video, stop, done } = this.#recording;
    this.#recording = null;
    stop();
    return { label, video, recording: done };
  }

  /**
   * Makes the session able to record again: `human.record()` is single-use
   * per instance. Page, context and cookies are preserved.
   */
  async renewHuman(): Promise<void> {
    this.#human = await createHumanFor(this.page, this.#settings, this.#notes, this.#human);
  }
}

/** Several times what it takes for the browser to announce a tab. */
const NEW_TAB_GRACE_MS = 150;

/** What an agent should hear when the page opened a tab it cannot see. */
export function newTabNote(url: string): string {
  return `note: the page opened a new tab at ${JSON.stringify(shownUrl(url))}. This session stays on the original tab: no tool sees or acts on the new one. To work with that page, open its address with human_goto.`;
}

/** Navigation's limit: never shorter than Playwright's own 30s default. */
export function navigationTimeoutMs(actionTimeoutMs: number): number {
  if (actionTimeoutMs === 0) return 0;
  return Math.max(30_000, actionTimeoutMs);
}

/**
 * What an agent should hear when a target moved during the approach.
 *
 * The action still landed on the element it was asked for — the cursor
 * followed it — so this is not an error. It is a fact about the page: its
 * layout was still settling, which makes any screenshot taken before the
 * action stale, and coordinates read off that screenshot unsafe.
 */
export function targetShiftNote(description: string): string {
  return (
    `note: the ${description}. The page was still settling, so a screenshot taken before ` +
    'this action may no longer match it — take a fresh one before acting on coordinates.'
  );
}

/** Collects one note per action whose target moved, into `notes`. */
function targetShiftNotes(notes: string[]): HumanPlugin {
  return {
    name: 'humanjs-mcp:target-shift-notes',
    afterAction(_action, result) {
      if (result.targetShifts && result.targetShifts.length > 0) {
        notes.push(targetShiftNote(describeTargetShifts(result.targetShifts)));
      }
    },
  };
}

/**
 * Every `Human` a session uses is built here, so none is missing its plugin.
 * One that takes over from `previous` picks the cursor up where it was left;
 * otherwise its first path starts in the corner of the page.
 */
function createHumanFor(
  page: Page,
  settings: HumanSettings,
  notes: string[],
  previous?: Human,
): Promise<Human> {
  return createHuman(page, {
    ...settings,
    plugins: [targetShiftNotes(notes)],
    ...(previous ? { initialMousePosition: previous.cursorPosition } : {}),
  });
}
