import type { Personality } from '../personality';
import type { Rng } from '../rng';

/**
 * Contract for plugins that extend a humanized session.
 *
 * Plugins are plain objects with optional lifecycle hooks. The host
 * (an adapter such as `@humanjs/playwright`) invokes hooks at the
 * appropriate moments — before/after each action and on error.
 *
 * Hooks can be sync or async. Hosts await each hook in registration order.
 *
 * Plugins observe. They cannot transform an action, stop it, or decide whether
 * it succeeded, and that includes by failing: when `beforeAction`,
 * `afterAction` or `onError` throws or rejects, the host
 *
 *  - goes on with the action, and returns or throws what it would have,
 *  - still calls the hook on the plugins that come after,
 *  - records the action once, as it went,
 *  - warns on the console the first time, naming the plugin and the hook.
 *
 * To make a run depend on what a plugin sees, keep it in the plugin and check
 * it from the script.
 *
 * @example A logger plugin
 * ```ts
 * const logger: HumanPlugin = {
 *   name: 'logger',
 *   beforeAction: (action) => console.log(`[${action.type}] starting`),
 *   afterAction: (action, result) =>
 *     console.log(`[${action.type}] took ${result.durationMs}ms`),
 * };
 * ```
 */
export interface HumanPlugin {
  /** Unique identifier used in logs and observability events. */
  readonly name: string;
  /**
   * Called once when the plugin is installed on a session, before any action.
   * Setup is the one place to fail: an error here fails the creation of the
   * session.
   */
  install?(context: PluginContext): void | Promise<void>;
  /** Called immediately before every action. Throwing does not prevent it. */
  beforeAction?(action: HumanAction): void | Promise<void>;
  /** Called immediately after an action completes successfully. */
  afterAction?(action: HumanAction, result: ActionResult): void | Promise<void>;
  /**
   * Called when an action throws. The host throws the action's error to the
   * caller after notifying every plugin; there is no need to re-throw it.
   */
  onError?(action: HumanAction, error: unknown): void | Promise<void>;
}

/**
 * Runtime context provided to a plugin's `install` hook.
 *
 * Contains the resolved personality and the session's seeded RNG so
 * plugins can produce deterministic output (e.g. logging fixtures).
 */
export interface PluginContext {
  /** The resolved personality this session is using. */
  readonly personality: Personality;
  /** The session's seeded RNG. Calling it consumes the shared sequence. */
  readonly rng: Rng;
  /**
   * The kind of pointer this session drives: a mouse cursor, or a finger on a
   * touch screen. Optional because adapters without touch support never set
   * it — treat a missing value as `'mouse'`.
   */
  readonly pointer?: Pointer;
}

/**
 * The pointing device a humanized session stands in for.
 *
 *  - `'mouse'`: a cursor that travels across the page, hovers, and clicks.
 *  - `'touch'`: a finger on a touch screen. It is not on the glass between
 *    contacts, so there is no travel path and no hover; scrolling is a swipe.
 */
export type Pointer = 'mouse' | 'touch';

/**
 * Action types HumanJS adapters are known to emit.
 *
 * Plugins can switch on these names for type-safe handling and get IDE
 * autocomplete on them — but `HumanAction.type` is intentionally widened
 * to accept any string so adapters can introduce custom or experimental
 * action types without a core release.
 */
export type KnownActionType =
  | 'check'
  | 'clear'
  | 'click'
  | 'doubleClick'
  | 'drag'
  | 'goBack'
  | 'goForward'
  | 'goto'
  | 'hover'
  | 'move'
  | 'paste'
  | 'read'
  | 'reload'
  | 'rightClick'
  | 'scroll'
  | 'selectOption'
  | 'selectText'
  | 'press'
  | 'sleep'
  | 'type'
  | 'uncheck'
  | 'upload';

/**
 * Loose action-type string: known names autocomplete in IDEs while any
 * other string still typechecks. Implemented with the `(string & {})`
 * idiom — TypeScript surfaces the literal members for completion but
 * widens the type to `string` for assignability.
 */
export type ActionType = KnownActionType | (string & {});

/**
 * A humanized action a plugin can observe.
 *
 * Plugins should treat unknown action types defensively — different
 * adapters emit different sets, and new types can be added at any time.
 */
export interface HumanAction {
  /** Action discriminator. Known values autocomplete; any string is accepted. */
  readonly type: ActionType;
  /** Action-specific parameters. Shape varies by `type`. */
  readonly params?: Readonly<Record<string, unknown>>;
}

/**
 * A target that moved while the cursor was on its way to it.
 *
 * A humanized action aims, travels, then commits — and a page can reflow in
 * between: an image finishes loading, a banner slides in, a list re-sorts.
 * The adapter notices, re-aims so the action still lands on the element that
 * was asked for, and reports the distance here.
 *
 * Worth surfacing because the person the motion stands in for cannot re-aim
 * mid-reach: where a shift is reported, a real user would have clicked
 * whatever slid under their cursor.
 */
export interface TargetShift {
  /** Horizontal distance the aim point moved, in CSS pixels. Positive is right. */
  readonly dx: number;
  /** Vertical distance the aim point moved, in CSS pixels. Positive is down. */
  readonly dy: number;
}

/** Outcome of a completed action, passed to `afterAction`. */
export interface ActionResult {
  /** Echo of the originating action's `type`. */
  readonly type: ActionType;
  /** Wall-clock duration in milliseconds. */
  readonly durationMs: number;
  /**
   * What the action found out, for the ones that find something out: the
   * adapter's own result for a scroll (where it went), a read (how many words)
   * or a click (the point it landed on). Absent for every other action, and
   * never the text that was typed, pasted or read: a plugin can send what it
   * sees anywhere. Its shape depends on `type` and on the adapter.
   */
  readonly value?: unknown;
  /**
   * Present only when the action's target moved during the approach — one
   * entry per time the cursor had to re-aim, in order. Absent on a page that
   * held still, and always absent in `speed: 'instant'`, which has no
   * approach to be overtaken during.
   */
  readonly targetShifts?: readonly TargetShift[];
}
