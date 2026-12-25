/**
 * Message contract for the dashboard WebSocket channel.
 *
 * `ServerMessage` flows CLI → dashboard; `ClientMessage` (editor commands)
 * flows dashboard → CLI. The CLI owns the canonical timeline: it applies every
 * command, regenerates the code, and broadcasts a fresh `state` snapshot.
 */

import type { TimelineEvent } from '@humanjs/playwright';
import type { Outside } from './capture/types';

/** A timeline event with a stable id so the editor can reference it. */
export interface Step extends TimelineEvent {
  readonly id: string;
  /** What a field that was empty held after typing in it. Exported tests assert it. */
  readonly fieldValue?: string;
  /** Set when the step happened in an iframe or another tab, which cannot be replayed. */
  readonly outside?: Outside;
}

export type AssertKind = 'visible' | 'text' | 'url';

/**
 * The longest a value can be, as captured and as edited, and the longest that
 * anything else in a command can: a selector, a label, a variable name. The
 * dashboard's inputs stop there, so that no edit is refused or too big to send.
 */
export const MAX_VALUE = 100_000;
export const MAX_TEXT = 4_000;

/** Fields an `update` command can change on a step. */
export interface StepPatch {
  /** Chosen selector (from the ranked candidates). */
  readonly target?: string;
  /** Chosen endpoints of a drag (from their ranked candidates). */
  readonly from?: string;
  readonly to?: string;
  /** Paths of the files an upload attaches, one for each that was recorded. */
  readonly files?: readonly string[];
  /** Edited captured value (type / paste). */
  readonly inputValue?: string;
  /** Free-text annotation, emitted as a comment above the step. */
  readonly label?: string;
  /** Environment variable the exported code reads the value from; `null` clears it. */
  readonly secret?: string | null;
}

/**
 * Per-step replay status, shown as a badge in the editor. `skipped` is a step
 * there was nothing to replay for, such as a masked password.
 */
export type ReplayStatus = 'running' | 'pass' | 'fail' | 'skipped';

/**
 * Whether new actions still become steps: `live` while the recording window is
 * open, `full` when the recording holds as many steps as it can, `closed` once
 * the window is gone. Editing, replaying and exporting work in all three.
 */
export type RecordingStatus = 'live' | 'full' | 'closed';

/** What the CLI has a browser window open for. It does one of these at a time. */
export type Activity = 'replay' | 'export';

/** CLI → dashboard. */
export type ServerMessage =
  | {
      readonly type: 'state';
      readonly targetUrl: string;
      readonly recording: RecordingStatus;
      /** What is running now, or null when a replay or a video export can start. */
      readonly activity: Activity | null;
      readonly steps: readonly Step[];
      readonly personality: string;
      readonly personalities: readonly string[];
      readonly code: string;
    }
  | {
      readonly type: 'exported';
      readonly path: string;
      /** Set for a video export whose replay failed partway — the file is truncated. */
      readonly partial?: boolean;
      /** Human-readable detail of the partial failure (the failing step + error). */
      readonly warning?: string;
    }
  | { readonly type: 'replayStarted' }
  | {
      readonly type: 'replayStep';
      readonly id: string;
      readonly status: ReplayStatus;
      readonly error?: string;
      /** Why the step was skipped. */
      readonly reason?: string;
    }
  | {
      readonly type: 'replayDone';
      readonly status: 'pass' | 'fail';
      /** How many steps were skipped, when the run got to its end. */
      readonly skipped?: number;
      /** True when the run was cancelled rather than failing on a step. */
      readonly aborted?: boolean;
      /** Step that failed, when `status` is `'fail'` and a specific step caused it. */
      readonly failedStepId?: string;
      /** Run-level error (page crashed / context failed), distinct from a step failure. */
      readonly error?: string;
      readonly durationMs: number;
    }
  | {
      readonly type: 'exportFailed';
      readonly format: ExportFormat;
      readonly error: string;
    };

/** What the export command (and a failure) can target. */
export type ExportFormat = 'spec' | 'script' | 'mp4' | 'gif';

/** dashboard → CLI. */
export type ClientMessage =
  | { readonly type: 'delete'; readonly id: string }
  | { readonly type: 'move'; readonly id: string; readonly toIndex: number }
  | { readonly type: 'reorder'; readonly ids: readonly string[] }
  | { readonly type: 'update'; readonly id: string; readonly patch: StepPatch }
  | {
      readonly type: 'addAssert';
      readonly afterId: string | null;
      readonly kind: AssertKind;
      readonly target?: string;
      readonly value?: string;
    }
  | { readonly type: 'setPersonality'; readonly personality: string }
  | { readonly type: 'export'; readonly format: ExportFormat }
  | { readonly type: 'replay' }
  | { readonly type: 'cancelReplay' };
