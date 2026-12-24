import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { PresetName } from '@humanjs/playwright';
import type { WebSocket } from 'ws';
import { type CapturedAction, RETRACT } from './capture/types';
import { parseCommand } from './commands';
import { type ExportFormat as CodeFormat, generateCode } from './export';
import type { Activity, ClientMessage, RecordingStatus, ServerMessage, Step } from './protocol';
import { replayNote } from './replay-note';
import type { DashboardServer } from './server';
import { TimelineStore } from './timeline-store';

/** Built-in personalities the dashboard switcher offers. */
const PERSONALITIES: readonly PresetName[] = ['careful', 'fast', 'distracted', 'precise'];

/** Default output filenames per format, written to the output directory. */
const OUTPUT_FILE: Record<CodeFormat, string> = {
  spec: 'humanjs-recording.spec.ts',
  script: 'humanjs-recording.ts',
};

/**
 * Changes closer together than this go out as one `state`. Each one carries the
 * whole timeline and its code, and a burst of actions needs only the last.
 */
const STATE_INTERVAL_MS = 40;

export interface SessionOptions {
  readonly targetUrl: string;
  readonly server: DashboardServer;
  /** Where exports are written. */
  readonly outputDir: string;
  /** The commands that need a browser, which the session does not have. */
  readonly replay: () => void;
  readonly cancelReplay: () => void;
  readonly exportVideo: (format: 'mp4' | 'gif') => void;
}

/**
 * One recording and the dashboards watching it: takes captured actions in,
 * applies the editor's commands, writes the code exports, and tells every
 * connected dashboard what changed.
 */
export class Session {
  readonly #options: SessionOptions;
  readonly #store = new TimelineStore();
  #personality: PresetName = 'careful';
  #closed = false;
  #activity: Activity | null = null;
  #warnedFull = false;
  #stateTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: SessionOptions) {
    this.#options = options;
    options.server.wss.on('connection', (socket) => this.#connect(socket));
  }

  /** The steps as they are now. */
  get steps(): readonly Step[] {
    return this.#store.list();
  }

  /**
   * The steps a replay or a video export runs, as they are when it asks. The
   * ones that cannot be replayed are left out: the dashboard says so on each.
   */
  readonly runnable = {
    list: (): readonly Step[] => this.steps.filter((step) => replayNote(step) === null),
  };

  get personality(): PresetName {
    return this.#personality;
  }

  /** Add an action captured in the recording window. */
  capture(action: CapturedAction): void {
    if (action.type === RETRACT) {
      this.#store.retract(action.key ?? '');
      this.#stateChanged();
      return;
    }
    if (!this.#store.full) this.#warnedFull = false;
    const kept = this.#store.capture(action);
    if (this.#store.full && !this.#warnedFull) {
      this.#warnedFull = true;
      const steps = this.#store.list().length;
      console.warn(`  The recording is full, at ${steps} steps. New actions are not recorded.`);
      console.warn('  Delete steps in the dashboard to go on, or export what you have.');
    }
    if (kept) this.#stateChanged();
  }

  /** What the browser is busy with. Dashboards offer to start something when it is null. */
  get activity(): Activity | null {
    return this.#activity;
  }

  set activity(activity: Activity | null) {
    this.#activity = activity;
    this.#stateChanged();
  }

  /** The recording window is gone. Everything else goes on working. */
  recordingClosed(): void {
    this.#closed = true;
    this.#stateChanged();
  }

  close(): void {
    clearTimeout(this.#stateTimer);
  }

  #connect(socket: WebSocket): void {
    socket.send(JSON.stringify(this.#state()));
    socket.on('message', (data) => {
      const command = parseCommand(parseJson(data.toString()));
      if (command) this.#apply(command);
      // The dashboard shows an edit before it is confirmed. Refusing one
      // without a word would leave it showing something that is not so.
      else socket.send(JSON.stringify(this.#state()));
    });
  }

  #apply(command: ClientMessage): void {
    switch (command.type) {
      case 'delete':
        this.#store.delete(command.id);
        break;
      case 'move':
        this.#store.move(command.id, command.toIndex);
        break;
      case 'reorder':
        this.#store.reorder(command.ids);
        break;
      case 'update':
        this.#store.update(command.id, command.patch);
        break;
      case 'addAssert':
        this.#store.addAssert(command.afterId, command.kind, command.target, command.value);
        break;
      case 'setPersonality':
        this.#personality =
          PERSONALITIES.find((name) => name === command.personality) ?? this.#personality;
        break;
      case 'export':
        // Replies with `exported` / `exportFailed`, not a state refresh.
        if (command.format === 'mp4' || command.format === 'gif') {
          this.#options.exportVideo(command.format);
        } else {
          void this.#exportCode(command.format);
        }
        return;
      case 'replay':
        this.#options.replay(); // streams its own `replay*` messages
        return;
      case 'cancelReplay':
        this.#options.cancelReplay();
        return;
    }
    this.#stateChanged();
  }

  async #exportCode(format: CodeFormat): Promise<void> {
    const { server, outputDir } = this.#options;
    const path = resolve(outputDir, OUTPUT_FILE[format]);
    try {
      await writeFile(path, this.#code(format), 'utf8');
      server.broadcast({ type: 'exported', path });
      console.log(`  Exported ${format === 'spec' ? 'test' : 'script'} → ${path}`);
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      server.broadcast({ type: 'exportFailed', format, error });
      console.warn(`  ${format} export failed: ${error}`);
    }
  }

  #code(format: CodeFormat): string {
    return generateCode(this.#store.list(), { format, personality: this.#personality });
  }

  #recording(): RecordingStatus {
    if (this.#closed) return 'closed';
    return this.#store.full ? 'full' : 'live';
  }

  #state(): ServerMessage {
    return {
      type: 'state',
      targetUrl: this.#options.targetUrl,
      recording: this.#recording(),
      activity: this.#activity,
      steps: this.#store.list(),
      personality: this.#personality,
      personalities: PERSONALITIES,
      code: this.#code('spec'),
    };
  }

  #stateChanged(): void {
    this.#stateTimer ??= setTimeout(() => {
      this.#stateTimer = undefined;
      this.#options.server.broadcast(this.#state());
    }, STATE_INTERVAL_MS);
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
