import type { TimelineEvent } from '@humanjs/playwright';
import type { CapturedAction } from './capture/types';
import type { AssertKind, Step, StepPatch } from './protocol';

/**
 * How many steps a recording holds. Hours of clicking stay well under it; a
 * page that sends actions in a loop does not, and every step costs memory and
 * makes each update of the dashboard slower.
 */
export const MAX_STEPS = 2_000;

/**
 * How many characters those steps hold together, selectors and typed text and
 * all. A step alone can be long, and 2,000 of the longest would be gigabytes.
 */
export const MAX_SIZE = 10_000_000;

/** What a step weighs. It never changes, so neither does its size. */
const sizes = new WeakMap<TimelineEvent, number>();
function sizeOf(step: TimelineEvent): number {
  const size = sizes.get(step) ?? JSON.stringify(step).length;
  sizes.set(step, size);
  return size;
}

/**
 * The canonical, editable timeline held by the CLI. Capture appends events;
 * the dashboard issues edit commands (delete / move / update / addAssert) that
 * change this list. Every step carries a stable id so edits can target it.
 *
 * Steps are valid `TimelineEvent`s (plus the id, which the codegen ignores), so
 * the list can be passed straight to `generateCode`.
 *
 * Every change builds a new array. A list someone already holds never moves
 * under them, which is what lets a replay run while the person keeps editing.
 */
export class TimelineStore {
  #steps: readonly Step[] = [];
  #counter = 0;
  /** The step each recorder key stands for. */
  readonly #idByKey = new Map<string, string>();

  /** The current steps, in order. Later changes do not reach the returned list. */
  list(): readonly Step[] {
    return this.#steps;
  }

  /** Whether the recording reached one of its limits and takes no more captures. */
  get full(): boolean {
    return this.#steps.length >= MAX_STEPS || this.#size >= MAX_SIZE;
  }

  get #size(): number {
    return this.#steps.reduce((total, step) => total + sizeOf(step), 0);
  }

  /** Append an event, assigning it an id. Returns false when full. */
  append(event: TimelineEvent & Pick<Step, 'fieldValue' | 'outside'>): boolean {
    if (this.full) return false;
    this.#steps = [...this.#steps, { ...event, id: this.#nextId() }];
    return true;
  }

  /**
   * Add a captured action, or bring the step it is a new version of up to date.
   * Returns false when it was not kept, for want of room.
   */
  capture(action: CapturedAction): boolean {
    const { type, params, inputValue, fieldValue, key, outside } = action;
    const id = key === undefined ? undefined : this.#idByKey.get(key);
    const existing = id === undefined ? undefined : this.#steps.find((step) => step.id === id);
    if (existing) {
      const revised = revise(existing, action);
      const growth = sizeOf(revised) - sizeOf(existing);
      if (growth > 0 && this.#size + growth > MAX_SIZE) return false;
      this.#replace(existing, revised);
      return true;
    }
    const added = this.append({
      type,
      params,
      tMs: 0,
      durationMs: 0,
      ...(inputValue === undefined ? {} : { inputValue }),
      ...(fieldValue === undefined ? {} : { fieldValue }),
      ...(outside === undefined ? {} : { outside }),
    });
    const step = this.#steps.at(-1);
    if (added && key !== undefined && step) this.#idByKey.set(key, step.id);
    return added;
  }

  /** Take back the step the recorder sent under `key`. */
  retract(key: string): void {
    const id = this.#idByKey.get(key);
    if (id !== undefined) this.delete(id);
  }

  delete(id: string): void {
    this.#steps = this.#steps.filter((step) => step.id !== id);
  }

  /** Move a step to a new index (clamped to the list bounds). */
  move(id: string, toIndex: number): void {
    const step = this.#steps.find((candidate) => candidate.id === id);
    if (!step) return;
    const rest = this.#steps.filter((candidate) => candidate !== step);
    const clamped = Math.max(0, Math.min(toIndex, rest.length));
    this.#steps = [...rest.slice(0, clamped), step, ...rest.slice(clamped)];
  }

  /** Reorder the timeline to match the given id order (a full-order set from a drag). */
  reorder(ids: readonly string[]): void {
    const byId = new Map(this.#steps.map((step) => [step.id, step]));
    const next: Step[] = [];
    for (const id of ids) {
      const step = byId.get(id);
      if (step) {
        next.push(step);
        byId.delete(id);
      }
    }
    // Keep any steps the client didn't mention (e.g. captured mid-drag) at the end.
    for (const step of this.#steps) if (byId.has(step.id)) next.push(step);
    this.#steps = next;
  }

  update(id: string, patch: StepPatch): void {
    const step = this.#steps.find((candidate) => candidate.id === id);
    if (step) this.#replace(step, applyPatch(step, patch));
  }

  /**
   * Insert an assertion step after `afterId`, or at the end when it is null or
   * names a step that has been deleted since.
   */
  addAssert(afterId: string | null, kind: AssertKind, target?: string, value?: string): void {
    const params: Record<string, unknown> = { kind };
    if (target !== undefined) params.target = target;
    if (value !== undefined) params.value = value;
    const step: Step = { id: this.#nextId(), type: 'assert', params, tMs: 0, durationMs: 0 };

    const found = this.#steps.findIndex((candidate) => candidate.id === afterId);
    const at = found === -1 ? this.#steps.length : found + 1;
    this.#steps = [...this.#steps.slice(0, at), step, ...this.#steps.slice(at)];
  }

  #replace(before: Step, after: Step): void {
    this.#steps = this.#steps.map((step) => (step === before ? after : step));
  }

  #nextId(): string {
    this.#counter += 1;
    return `s${this.#counter}`;
  }
}

/**
 * A step as the recorder now has it, with what the user did to it kept: the
 * selector they chose, their label, the secret flag.
 */
function revise(step: Step, action: CapturedAction): Step {
  const { target: _target, candidates: _candidates, ...changed } = action.params;
  // A version without a value is a masked one, whatever an earlier one had.
  const { inputValue: _inputValue, fieldValue: _fieldValue, ...rest } = step;
  return {
    ...rest,
    type: action.type,
    params: { ...step.params, ...changed },
    ...(action.inputValue === undefined ? {} : { inputValue: action.inputValue }),
    ...(action.fieldValue === undefined ? {} : { fieldValue: action.fieldValue }),
  };
}

function applyPatch(step: Step, patch: StepPatch): Step {
  const params: Record<string, unknown> = { ...step.params };
  for (const name of ['target', 'from', 'to', 'label'] as const) {
    if (patch[name] !== undefined) params[name] = patch[name];
  }
  if (patch.files !== undefined) resolveFiles(params, patch.files);
  if (patch.secret !== undefined) {
    if (patch.secret === null) delete params.secret;
    else params.secret = patch.secret;
  }
  if (patch.inputValue === undefined) return { ...step, params };
  // The field would hold the new text now, unless the page is one that changes
  // what goes in. Then only typing it would tell.
  const { fieldValue, ...rest } = step;
  const kept = fieldValue !== undefined && fieldValue === step.inputValue;
  return {
    ...rest,
    params,
    inputValue: patch.inputValue,
    ...(kept ? { fieldValue: patch.inputValue } : {}),
  };
}

/**
 * Put the paths the user gave in an upload. A file without one keeps its name,
 * and the step stays marked until every file has a path.
 */
function resolveFiles(params: Record<string, unknown>, paths: readonly string[]): void {
  const names = Array.isArray(params.names) ? params.names : [];
  const isChosen = (path: string): boolean => path.trim() !== '';
  params.files = paths.map((path, index) => (isChosen(path) ? path : (names[index] ?? '')));
  if (paths.length > 0 && paths.length >= names.length && paths.every(isChosen)) {
    delete params.unresolved;
  } else {
    params.unresolved = ['files'];
  }
}
