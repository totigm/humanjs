import { type KnownActionType, sleep } from '@humanjs/core';
import type { Page } from 'playwright';
import type { Human, KeyOrChord, SelectOptionValues } from '../index';
import type { TimelineEvent } from './index';
import { asText, commentText, literal, quote } from './literals';
import { resolveMouseTarget, resolveScrollTarget } from './targets';

/**
 * Everything a timeline event can be, defined once per action type: the params
 * it carries, the code it exports to, and the call that replays it. The table
 * at the end is a `Record` over every type, so one that records without being
 * able to export or replay does not compile.
 */

/**
 * The action types found in a timeline: whatever the adapter records, plus the
 * `assert` steps the generator's editor adds. (`record` is the action that wraps
 * a recording, and never appears inside one.)
 */
export type TimelineActionType = Exclude<KnownActionType, 'record'> | 'assert';

/** A name generated code uses, for the file's header to provide. */
export type GeneratedName = 'expect' | 'fromEnv' | 'KeyOrChord' | 'sleep';

export interface EmitContext {
  /** Add the assertions that follow from recorded state. Only a test wants them. */
  readonly asserts?: boolean;
  /** The origin `goto` URLs are written relative to. */
  readonly baseOrigin?: string;
  /** Called with each name the emitted code needs defined. */
  readonly use: (name: GeneratedName) => void;
}

export interface RunContext {
  readonly human: Human;
  readonly page: Page;
}

export interface ActionDefinition {
  /** What is wrong with an event's params, or null. */
  readonly problem: (params: unknown) => string | null;
  /** Why an event with good params has nothing to replay, or null. */
  readonly skip: (event: TimelineEvent) => string | null;
  /** The event as unindented source code: a call, and any assertion that follows from it. */
  readonly emit: (event: TimelineEvent, context: EmitContext) => string;
  /** The same call, made for real. */
  readonly run: (event: TimelineEvent, context: RunContext) => Promise<unknown>;
}

// ────────── params ──────────

/** What a param may hold. */
interface Kind<T> {
  readonly expects: string;
  readonly accepts: (value: unknown) => value is T;
}

type Params<S extends Shape> = {
  readonly [K in keyof S]: S[K] extends Kind<infer T> ? T : never;
};
type Shape = Readonly<Record<string, Kind<unknown>>>;

const text: Kind<string> = {
  expects: 'a string',
  accepts: (value) => typeof value === 'string',
};
const number: Kind<number> = {
  expects: 'a number',
  accepts: (value): value is number => Number.isFinite(value),
};
const flag: Kind<boolean> = {
  expects: 'true or false',
  accepts: (value) => typeof value === 'boolean',
};
const files: Kind<string | string[]> = {
  expects: 'a file name or a list of them',
  accepts: (value): value is string | string[] =>
    text.accepts(value) || (Array.isArray(value) && value.every(text.accepts)),
};
const options: Kind<SelectOptionValues> = {
  expects: 'an option value, { value }, { label }, { index }, or a list of them',
  accepts: (value): value is SelectOptionValues =>
    value === null || (Array.isArray(value) ? value.every(isOption) : isOption(value)),
};

function isOption(value: unknown): boolean {
  if (typeof value === 'string') return true;
  if (typeof value !== 'object' || value === null) return false;
  const entries = Object.entries(value);
  return (
    entries.length > 0 &&
    entries.every(([key, field]) =>
      key === 'index'
        ? optional(number).accepts(field)
        : /^(value|label)$/.test(key) && optional(text).accepts(field),
    )
  );
}

function oneOf<const T extends string>(...values: readonly T[]): Kind<T> {
  return {
    expects: `one of ${values.join(', ')}`,
    accepts: (value): value is T => (values as readonly unknown[]).includes(value),
  };
}

function optional<T>(kind: Kind<T>): Kind<T | undefined> {
  return {
    expects: kind.expects,
    accepts: (value): value is T | undefined => value === undefined || kind.accepts(value),
  };
}

/** Defines an action. Its `emit` and `run` see params that have been checked against `shape`. */
function action<S extends Shape>(
  shape: S,
  definition: {
    /** What the shape alone cannot say about the params. */
    readonly problem?: (params: Params<S>) => string | null;
    readonly skip?: (params: Params<S>, event: TimelineEvent) => string | null;
    readonly emit: (params: Params<S>, context: EmitContext, event: TimelineEvent) => string;
    readonly run: (
      params: Params<S>,
      context: RunContext,
      event: TimelineEvent,
    ) => Promise<unknown>;
  },
): ActionDefinition {
  const paramsOf = (event: TimelineEvent) => event.params as Params<S>;
  return {
    problem: (params) => {
      if (typeof params !== 'object' || params === null || Array.isArray(params)) {
        return 'params must be an object';
      }
      const given = params as Readonly<Record<string, unknown>>;
      for (const [name, kind] of Object.entries(shape)) {
        if (!kind.accepts(given[name])) return `params.${name} must be ${kind.expects}`;
      }
      return definition.problem?.(params as Params<S>) ?? null;
    },
    skip: (event) => definition.skip?.(paramsOf(event), event) ?? null,
    emit: (event, context) => definition.emit(paramsOf(event), context, event),
    run: (event, context) => definition.run(paramsOf(event), context, event),
  };
}

// ────────── targets ──────────

// A raw-coordinate target has no selector, so generated code keeps the
// coordinate and flags it — converting it to a guessed locator would silently
// change behavior (canvas/map/pixel-precise clicks).
const POINT_COMMENT = ' // raw coordinate — replace with a locator for a stable selector';

/** Mouse targets as call arguments, and the flag to put after the call. */
function targetArgs(...targets: readonly string[]): { code: string; comment: string } {
  const values = targets.map(resolveMouseTarget);
  return {
    code: values.map(literal).join(', '),
    comment: values.some((value) => typeof value !== 'string') ? POINT_COMMENT : '',
  };
}

/** An action whose only param is a mouse target: a selector or a point. */
const pointerAction = (name: 'click' | 'doubleClick' | 'move' | 'rightClick') =>
  action(
    { target: text },
    {
      emit: ({ target }) => {
        const { code, comment } = targetArgs(target);
        return `await human.${name}(${code});${comment}`;
      },
      run: ({ target }, { human }) => human[name](resolveMouseTarget(target)),
    },
  );

/** An action whose only param is an element. */
const elementAction = (name: 'check' | 'clear' | 'hover' | 'uncheck') =>
  action(
    { target: text },
    {
      emit: ({ target }) => `await human.${name}(${quote(target)});`,
      run: ({ target }, { human }) => human[name](target),
    },
  );

// ────────── text input ──────────

const UNCAPTURED_COMMENT =
  ' // input not captured (masked or captureInputs disabled) — fill in (e.g. process.env.X)';

/** The variable a secret is read from, in characters every shell accepts in a name. */
const variableName = (secret: string): string => secret.replace(/[^A-Za-z0-9_]/g, '_');

/** The recorded text, or undefined when there was some and it was left out. */
function recordedText(length: number | undefined, event: TimelineEvent): string | undefined {
  return event.inputValue ?? (length === 0 ? '' : undefined);
}

const inputAction = (name: 'paste' | 'type') =>
  action(
    { target: text, length: optional(number), secret: optional(text) },
    {
      skip: ({ length, secret }, event) =>
        !secret && recordedText(length, event) === undefined
          ? 'the text was not recorded (a password, or captureInputs was off)'
          : null,
      emit: ({ target, length, secret }, { asserts, use }, event) => {
        if (secret) {
          use('fromEnv');
          // No assertion here: a failing one prints the value it expected,
          // which would put the secret in the CI log.
          return `await human.${name}(${quote(target)}, fromEnv(${quote(variableName(secret))}));`;
        }
        const value = recordedText(length, event);
        if (value === undefined) {
          return `await human.${name}(${quote(target)}, '');${UNCAPTURED_COMMENT}`;
        }
        const call = `await human.${name}(${quote(target)}, ${quote(value)});`;
        if (!asserts || event.fieldValue === undefined) return call;
        use('expect');
        return `${call}\nawait expect(page.locator(${quote(target)})).toHaveValue(${quote(event.fieldValue)});`;
      },
      run: ({ target, length, secret }, { human }, event) =>
        human[name](
          target,
          secret ? fromEnv(variableName(secret)) : (recordedText(length, event) ?? ''),
        ),
    },
  );

/** The environment variable an event takes its text from, or undefined when it does not. */
export function secretOf({ type, params }: TimelineEvent): string | undefined {
  if ((type !== 'type' && type !== 'paste') || typeof params.secret !== 'string') return undefined;
  return params.secret === '' ? undefined : variableName(params.secret);
}

/** What the `fromEnv` helper in exported code does, for a replay. */
function fromEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set the ${name} environment variable to replay this step.`);
  return value;
}

// ────────── the rest ──────────

/** Chords whose literal type is certainly part of `KeyOrChord`. Others need a cast to compile. */
const TYPED_CHORD =
  /^(?:(?:Mod|CmdOrCtrl|CommandOrControl|Cmd|Command|Meta|Win|Super|Ctrl|Control|Alt|Option|Opt|Shift)\+){0,2}(?:[A-Z0-9]|F[1-9]|F1[0-2]|Arrow(?:Up|Down|Left|Right)|Page(?:Up|Down)|Home|End|Enter|Tab|Escape|Space|Backspace|Delete|Insert)$/;

/** An options argument, with its leading comma, or nothing when none are set. */
function optionsArg(given: Readonly<Record<string, unknown>>): string {
  const code = literal(given);
  return code === '{}' ? '' : `, ${code}`;
}

/** `url` as a path when it is under `origin`, for use with Playwright's `baseURL`. */
export function relativeUrl(url: string, origin: string | undefined): string {
  if (origin === undefined || !url.startsWith(origin)) return url;
  const path = url.slice(origin.length);
  if (path === '') return '/';
  // `https://a.com` also starts `https://a.com:443/x`, which has no path there.
  return /^[/?#]/.test(path) ? path : url;
}

const navigation = (name: 'goBack' | 'goForward' | 'reload') =>
  action({}, { emit: () => `await human.${name}();`, run: (_params, { human }) => human[name]() });

/** A read of a word count or of literal text: neither says what was on the page. */
const readsNoElement = (target: string): boolean => /^(?:\d+ words|text:\d+ chars)$/.test(target);

const normalizeText = (value: string | null): string => (value ?? '').replace(/\s+/g, ' ').trim();

const ACTIONS: Readonly<Record<TimelineActionType, ActionDefinition>> = {
  goto: action(
    { url: text },
    {
      emit: ({ url }, { baseOrigin }) =>
        `await human.goto(${quote(relativeUrl(url, baseOrigin))});`,
      run: ({ url }, { human }) => human.goto(url),
    },
  ),
  reload: navigation('reload'),
  goBack: navigation('goBack'),
  goForward: navigation('goForward'),

  click: pointerAction('click'),
  rightClick: pointerAction('rightClick'),
  doubleClick: pointerAction('doubleClick'),
  move: pointerAction('move'),
  hover: elementAction('hover'),
  drag: action(
    { from: text, to: text },
    {
      emit: ({ from, to }) => {
        const { code, comment } = targetArgs(from, to);
        return `await human.drag(${code});${comment}`;
      },
      run: ({ from, to }, { human }) =>
        human.drag(resolveMouseTarget(from), resolveMouseTarget(to)),
    },
  ),

  type: inputAction('type'),
  paste: inputAction('paste'),
  clear: elementAction('clear'),
  press: action(
    { key: text },
    {
      emit: ({ key }, { use }) => {
        if (TYPED_CHORD.test(key)) return `await human.press(${quote(key)});`;
        use('KeyOrChord');
        return `await human.press(${quote(key)} as KeyOrChord);`;
      },
      run: ({ key }, { human }) => human.press(key as KeyOrChord),
    },
  ),

  check: elementAction('check'),
  uncheck: elementAction('uncheck'),
  selectOption: action(
    { target: text, values: options },
    {
      emit: ({ target, values }) =>
        `await human.selectOption(${quote(target)}, ${literal(values)});`,
      run: ({ target, values }, { human }) => human.selectOption(target, values),
    },
  ),
  upload: action(
    { target: text, files },
    {
      emit: (p) => `await human.upload(${quote(p.target)}, ${literal(p.files)});`,
      run: (p, { human }) => human.upload(p.target, p.files),
    },
  ),
  selectText: action(
    { target: text, text: optional(text) },
    {
      // An empty substring selects nothing in particular: the whole element.
      emit: (p) =>
        `await human.selectText(${quote(p.target)}${optionsArg({ text: p.text || undefined })});`,
      run: (p, { human }) => human.selectText(p.target, p.text ? { text: p.text } : undefined),
    },
  ),

  read: action(
    {
      target: text,
      kind: optional(oneOf('prose', 'code', 'scan')),
      wpmMultiplier: optional(number),
      scrollIntoView: optional(flag),
      withMotion: optional(flag),
    },
    {
      skip: ({ target }) =>
        readsNoElement(target) ? `it was recorded as ${target}, not as an element` : null,
      emit: ({ target, kind, wpmMultiplier, scrollIntoView, withMotion }, { asserts, use }) => {
        // The text itself is never recorded — a note instead of broken code.
        if (readsNoElement(target)) {
          return `// human.read(...) — ${target}; original target not captured`;
        }
        const set = optionsArg({ kind, wpmMultiplier, scrollIntoView, withMotion });
        const call = `await human.read(${quote(target)}${set});`;
        if (!asserts) return call;
        use('expect');
        return `${call}\nawait expect(page.locator(${quote(target)})).toBeVisible();`;
      },
      run: ({ target, kind, wpmMultiplier, scrollIntoView, withMotion }, { human }) =>
        human.read(target, { kind, wpmMultiplier, scrollIntoView, withMotion }),
    },
  ),
  scroll: action(
    {
      target: optional(text),
      within: optional(text),
      axis: optional(oneOf('x', 'y')),
      block: optional(oneOf('start', 'center', 'end', 'nearest')),
      overshoot: optional(flag),
      withPauses: optional(flag),
    },
    {
      emit: ({ target, within, axis, block, overshoot, withPauses }) => {
        const set = optionsArg({ within, axis, block, overshoot, withPauses });
        return `await human.scroll(${literal(resolveScrollTarget(target ?? 'natural'))}${set});`;
      },
      run: ({ target, within, axis, block, overshoot, withPauses }, { human }) =>
        human.scroll(resolveScrollTarget(target ?? 'natural'), {
          within,
          axis,
          block,
          overshoot,
          withPauses,
        }),
    },
  ),
  sleep: action(
    { ms: number },
    {
      emit: ({ ms }, { use }) => {
        use('sleep');
        return `await sleep(${ms});`;
      },
      run: ({ ms }) => sleep(ms),
    },
  ),

  // Checked with plain Playwright APIs, so that replaying needs no
  // `@playwright/test`: close to what `expect` does, without its retries on
  // text and URL.
  assert: action(
    {
      kind: optional(oneOf('visible', 'text', 'url')),
      target: optional(text),
      value: optional(text),
    },
    {
      problem: ({ kind, target, value }) => {
        if (kind === 'url') return value === undefined ? 'params.value must be a URL' : null;
        return target ? null : 'params.target must be a selector';
      },
      emit: ({ kind, target, value }, { use }) => {
        use('expect');
        if (kind === 'url') return `await expect(page).toHaveURL(${quote(value ?? '')});`;
        const subject = `await expect(page.locator(${quote(target ?? '')}))`;
        return kind === 'text'
          ? `${subject}.toHaveText(${quote(value ?? '')});`
          : `${subject}.toBeVisible();`;
      },
      run: async ({ kind, target, value }, { page }) => {
        if (kind === 'url') {
          if (page.url() !== value) throw mismatch('URL', value, page.url());
          return;
        }
        const locator = page.locator(target ?? '').first();
        await locator.waitFor({ state: 'visible' });
        if (kind !== 'text') return;
        const [expected, actual] = [
          normalizeText(value ?? ''),
          normalizeText(await locator.textContent()),
        ];
        if (actual !== expected) throw mismatch('text', expected, actual);
      },
    },
  ),
};

function mismatch(what: string, expected: string | undefined, actual: string): Error {
  return new Error(`expected ${what} ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

/** Every known action type, for messages that list them. */
export const ACTION_TYPES: readonly string[] = Object.keys(ACTIONS);

/** The definition of an event's type, or undefined when the type is not known here. */
export function actionFor(type: string): ActionDefinition | undefined {
  // `hasOwn`, because the type may come from a file and `ACTIONS.constructor` exists.
  return Object.hasOwn(ACTIONS, type) ? ACTIONS[type as TimelineActionType] : undefined;
}

/**
 * Why a replay should pass over an event, or null when there is something to do.
 * Skipping is for a step the recording itself says nothing useful about; one
 * that says something broken is a failure, see {@link problemWith}.
 */
export function skipReason(event: TimelineEvent): string | null {
  const definition = actionFor(event.type);
  if (definition === undefined) return `unknown action type ${JSON.stringify(event.type)}`;
  if (event.error !== undefined) return `it failed when it was recorded: ${event.error}`;
  return problemWith(event) === null ? definition.skip(event) : null;
}

/** Why an event cannot be carried out as recorded, or null when it can. */
export function problemWith(event: TimelineEvent): string | null {
  const malformed = actionFor(event.type)?.problem(event.params) ?? null;
  if (malformed !== null) return malformed;
  const { unresolved } = event.params;
  if (!Array.isArray(unresolved) || unresolved.length === 0) return null;
  const described = unresolved
    .map(asText)
    .map((name) => `${name} (${asText(event.params[name])})`)
    .join(' and ');
  // Every other param that can be missing is a selector. A page is never told
  // where the files it was given are.
  const missing = unresolved.every((name) => name === 'files') ? 'path' : 'selector';
  return `no ${missing} was recorded for its ${described}. Write one into the timeline and remove "unresolved"`;
}

/** An event as source code, or as a comment when it cannot be written as a call. */
export function emitEvent(event: TimelineEvent, context: EmitContext): string {
  const definition = actionFor(event.type);
  if (definition === undefined) return `// unsupported action: ${commentText(event.type)}`;
  const problem = problemWith(event);
  if (problem !== null) {
    return `// left out: ${event.type} — ${commentText(problem)}`;
  }
  if (event.error !== undefined) {
    const call = definition.emit(event, { ...context, asserts: false, use: () => undefined });
    return `// left out, it failed when it was recorded: ${commentText(call)}`;
  }
  return definition.emit(event, context);
}
