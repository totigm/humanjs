import { type CapturedAction, NAV_INTENT, RETRACT } from '../capture/types';
import { inferSelectors } from './selectors';

declare global {
  interface Window {
    /** Binding exposed by the CLI; receives each captured action. */
    __humanjsEmit?: (action: CapturedAction) => void;
  }
}

function send(action: CapturedAction): void {
  try {
    window.__humanjsEmit?.(action);
  } catch {
    // Binding not ready yet (very early event) — drop it; the next one lands.
  }
}

/**
 * Where to act on `el`: the best selector, and the others to choose from. They
 * may find a part of it that is as good to point at, unless it has to be `el`.
 */
export function targetParams(
  el: Element,
  { itself = false }: { readonly itself?: boolean } = {},
): Record<string, unknown> {
  const candidates = inferSelectors(el, { itself });
  return { target: candidates[0] ?? '', candidates };
}

/**
 * The steps this page has sent, and the ones it is about to.
 *
 * A step goes out as soon as it is known to have happened, because the page may
 * be gone a moment later: a click is often what navigates. Some turn out to be
 * something else (the first click of a triple click is the start of a
 * selection), and some are still growing (a field being typed into). So each
 * step has a key, and sending again under the same key changes it.
 */
export class Steps {
  readonly #document = crypto.getRandomValues(new Uint32Array(2)).join('');
  readonly #waiting = new Map<string, { timer: ReturnType<typeof setTimeout>; task: () => void }>();
  /** Running what was waiting, in order: a step recorded by one must not hurry the next. */
  #flushing = false;
  #count = 0;
  #last: {
    readonly key: string;
    readonly action: CapturedAction;
    readonly el: Element | null;
  } | null = null;

  /** Called before a new step goes out, to finish what came before it. */
  onBefore: () => void = () => {};

  newKey(): string {
    this.#count += 1;
    return `${this.#document}-${this.#count}`;
  }

  /** Record a new step. What was waiting happened earlier, so it goes first. */
  add(action: CapturedAction, el: Element | null = null): string {
    this.flush();
    this.onBefore();
    const key = this.newKey();
    this.put(key, action, el);
    return key;
  }

  /** Send a step under a key of the caller's: a new step, or a new version of one. */
  put(key: string, action: CapturedAction, el: Element | null = null): void {
    this.#last = { key, action, el };
    send({ ...action, key });
  }

  /** The key of the last step, when that step was about `el`. */
  lastKeyFor(el: Element): string | null {
    return this.#last?.el === el ? this.#last.key : null;
  }

  /** Whether nothing followed the step sent under `key`. */
  isLast(key: string): boolean {
    return this.#last?.key === key;
  }

  /** Take back the last step, when it is `key` and nothing followed it. */
  retractIfLast(key: string | undefined): void {
    if (key === undefined || !this.isLast(key)) return;
    this.#last = null;
    this.retract(key);
  }

  /** Take back the last step and return it, when it is a click on `el` and nothing followed it. */
  takeClickOn(el: Element): CapturedAction | null {
    const last = this.#last;
    if (last?.el !== el || last.action.type !== 'click') return null;
    this.retractIfLast(last.key);
    return last.action;
  }

  /** Whether something is waiting under this name. */
  isWaiting(name: string): boolean {
    return this.#waiting.has(name);
  }

  retract(key: string): void {
    send({ type: RETRACT, params: {}, key });
  }

  /**
   * Tell the CLI that the person did something, whether or not it becomes a
   * step. It tells a navigation that follows from a gesture, which replaying
   * the gesture reproduces, from one made in the address bar.
   */
  gesture(): void {
    send({ type: NAV_INTENT, params: {} });
  }

  // ────────── work put off for a moment ──────────

  /** Run `task` in `ms`, replacing what was waiting under the same name. */
  later(name: string, ms: number, task: () => void): void {
    this.cancel(name);
    this.#waiting.set(name, { task, timer: setTimeout(() => this.flush(name), ms) });
  }

  cancel(name: string): void {
    clearTimeout(this.#waiting.get(name)?.timer);
    this.#waiting.delete(name);
  }

  /**
   * Run what is waiting now, in the order it was put off: another step, or the
   * end of the page, is here. With a name, stop after that one.
   */
  flush(last?: string): void {
    if (this.#flushing || (last !== undefined && !this.#waiting.has(last))) return;
    this.#flushing = true;
    try {
      for (const [name, { task }] of [...this.#waiting]) {
        this.cancel(name);
        task();
        if (name === last) break;
      }
    } finally {
      this.#flushing = false;
    }
  }
}
