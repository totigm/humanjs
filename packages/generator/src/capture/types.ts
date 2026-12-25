/**
 * What the in-page recorder posts to the CLI over the `__humanjsEmit` binding.
 * Deliberately DOM-free so both the Node capture wiring and the browser-side
 * recorder can share the types.
 *
 * The CLI stamps `tMs` / `durationMs` on receipt to turn an action into a
 * `@humanjs/playwright` `TimelineEvent`.
 */
export interface CapturedAction {
  /** A HumanJS primitive name: `click`, `type`, `press`, `scroll`, … */
  readonly type: string;
  /** Primitive params — `{ target }`, `{ key }`, `{ values }`, etc. Includes ranked selector `candidates` for element-targeted actions. */
  readonly params: Readonly<Record<string, unknown>>;
  /** Captured field value for `type` / `paste`; omitted for password fields (masked). */
  readonly inputValue?: string;
  /**
   * For `type` / `paste` into a field that was empty: what it held afterwards,
   * which the page may have reformatted. Masked together with `inputValue`.
   */
  readonly fieldValue?: string;
  /** Names the step this is a version of. A second action with the same key changes that step. */
  readonly key?: string;
  /** Where the action happened, when that is not the page being recorded. */
  readonly outside?: Outside;
}

/** A frame or a tab other than the main frame of the first page. */
export interface Outside {
  readonly place: 'iframe' | 'popup';
  readonly url: string;
}

/** Sent on each gesture; advances a clock, never a step. */
export const NAV_INTENT = '__navIntent';

/** Takes back the step sent under the same `key`. */
export const RETRACT = '__retract';
