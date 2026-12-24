import { MAX_TEXT, MAX_VALUE } from '../protocol';
import { type CapturedAction, NAV_INTENT, RETRACT } from './types';

/**
 * Checks what arrives over the `__humanjsEmit` binding.
 *
 * The binding is installed on every page of the recorded browser, so any
 * script on those pages can call it, not only the recorder. What it sends ends
 * up in the timeline, in exported code, and in a replay that runs with the
 * user's own access. So an action is rebuilt from the parts the recorder is
 * known to send: an unknown type is dropped, an unknown param is left behind,
 * and every string has a ceiling.
 *
 * This cannot tell a real click from one a page made up. That is why replaying
 * stays something the user starts, and why the steps are shown first.
 */

const MAX_LIST = 200;
/** The recorder offers one candidate per way of finding an element. */
const MAX_CANDIDATES = 20;
const MAX_KEY = 64;

type ParamKind = 'selector' | 'selectors' | 'text' | 'texts' | 'axis' | 'control' | 'modifiers';

/** The values of the params that are one of a few words. */
const WORDS: Readonly<Partial<Record<ParamKind, readonly string[]>>> = {
  axis: ['x', 'y'],
  control: ['date', 'time', 'datetime-local', 'month', 'week', 'color'],
};

const MODIFIERS = ['Mod', 'Shift', 'Alt'];

/** Every action type the recorder emits, and the params it may carry. */
const ACTIONS: Readonly<Record<string, Readonly<Record<string, ParamKind>>>> = {
  click: { target: 'selector', candidates: 'selectors', modifiers: 'modifiers' },
  doubleClick: { target: 'selector', candidates: 'selectors', modifiers: 'modifiers' },
  rightClick: { target: 'selector', candidates: 'selectors' },
  type: { target: 'selector', candidates: 'selectors', control: 'control' },
  paste: { target: 'selector', candidates: 'selectors' },
  clear: { target: 'selector', candidates: 'selectors' },
  check: { target: 'selector', candidates: 'selectors', modifiers: 'modifiers' },
  uncheck: { target: 'selector', candidates: 'selectors', modifiers: 'modifiers' },
  selectOption: { target: 'selector', candidates: 'selectors', values: 'texts' },
  selectText: { target: 'selector', candidates: 'selectors', text: 'text' },
  press: { key: 'selector' },
  scroll: { target: 'selector', within: 'selector', axis: 'axis' },
  // Names only. Which files to attach is the user's to say: see `asUpload`.
  upload: { target: 'selector', candidates: 'selectors', names: 'texts' },
  drag: {
    from: 'selector',
    to: 'selector',
    fromCandidates: 'selectors',
    toCandidates: 'selectors',
  },
  [NAV_INTENT]: {},
  [RETRACT]: {},
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseParam(value: unknown, kind: ParamKind): string | string[] | undefined {
  const words = WORDS[kind];
  if (words) return words.find((word) => word === value);
  if (kind === 'modifiers') {
    if (!Array.isArray(value)) return undefined;
    const held = MODIFIERS.filter((name) => value.includes(name));
    return held.length > 0 && held.length === value.length ? held : undefined;
  }
  const limit = kind === 'text' ? MAX_VALUE : MAX_TEXT;
  if (kind === 'selectors' || kind === 'texts') {
    const longest = kind === 'selectors' ? MAX_CANDIDATES : MAX_LIST;
    if (!Array.isArray(value) || value.length > longest) return undefined;
    const strings = value.filter(
      (item): item is string => typeof item === 'string' && item.length <= limit,
    );
    // One selector less is still the same step. One value less is another one.
    return kind === 'texts' && strings.length < value.length ? undefined : strings;
  }
  return typeof value === 'string' && value.length <= limit ? value : undefined;
}

/**
 * An upload as a timeline step. The names say what was chosen, and nothing says
 * where it is, so `files` is marked as still to be resolved. The mark is made
 * here, not by the recorder: a page has no way to send `files` without it.
 */
function asUpload(params: Record<string, unknown>): Record<string, unknown> {
  const names = Array.isArray(params.names) ? params.names : [];
  return { ...params, names, files: names, unresolved: ['files'] };
}

/** Returns the action rebuilt from its known parts, or null if it is not one. */
export function parseCapturedAction(value: unknown): CapturedAction | null {
  if (!isRecord(value) || typeof value.type !== 'string' || !isRecord(value.params)) return null;
  if (!Object.hasOwn(ACTIONS, value.type)) return null;

  const params: Record<string, unknown> = {};
  for (const [name, kind] of Object.entries(ACTIONS[value.type] ?? {})) {
    if (value.params[name] === undefined) continue;
    const parsed = parseParam(value.params[name], kind);
    // A param the recorder always sends well-formed arriving malformed means
    // the recorder did not send it. Half an action is worse than none.
    if (parsed === undefined) return null;
    params[name] = parsed;
  }

  const { inputValue, fieldValue, key } = value;
  if (key !== undefined && (typeof key !== 'string' || !key || key.length > MAX_KEY)) return null;
  const action = {
    type: value.type,
    params: value.type === 'upload' ? asUpload(params) : params,
    ...(key === undefined ? {} : { key }),
  };
  const takesText = value.type === 'type' || value.type === 'paste';
  if (!takesText || inputValue === undefined) return action;
  if (typeof inputValue !== 'string') return null;
  // Too long to keep, but it was typed: like a masked one, the step goes without.
  if (inputValue.length > MAX_VALUE) return action;
  // What the field held is only as good to keep as the text that went in: a
  // masked step, which has no `inputValue`, never gets here.
  if (fieldValue === undefined) return { ...action, inputValue };
  if (typeof fieldValue !== 'string') return null;
  return { ...action, inputValue, ...(fieldValue.length > MAX_VALUE ? {} : { fieldValue }) };
}
