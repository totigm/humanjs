import type { CapturedAction } from './types';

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

/** Sentinel the recorder pings on each gesture; advances a clock, never a step. */
export const NAV_INTENT = '__navIntent';

/** The longest string worth keeping: a long textarea fits, a flood does not. */
const MAX_STRING = 100_000;
/** Selectors and keys are short; past this it is not one the recorder wrote. */
const MAX_SELECTOR = 4_000;
const MAX_LIST = 200;

type ParamKind = 'selector' | 'selectors' | 'text' | 'texts';

/** Every action type the recorder emits, and the params it may carry. */
const ACTIONS: Readonly<Record<string, Readonly<Record<string, ParamKind>>>> = {
  click: { target: 'selector', candidates: 'selectors' },
  rightClick: { target: 'selector', candidates: 'selectors' },
  type: { target: 'selector', candidates: 'selectors' },
  check: { target: 'selector', candidates: 'selectors' },
  uncheck: { target: 'selector', candidates: 'selectors' },
  selectOption: { target: 'selector', candidates: 'selectors', values: 'texts' },
  selectText: { target: 'selector', candidates: 'selectors', text: 'text' },
  press: { key: 'selector' },
  scroll: { target: 'selector' },
  drag: {
    from: 'selector',
    to: 'selector',
    fromCandidates: 'selectors',
    toCandidates: 'selectors',
  },
  [NAV_INTENT]: {},
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseParam(value: unknown, kind: ParamKind): string | string[] | undefined {
  const limit = kind === 'text' || kind === 'texts' ? MAX_STRING : MAX_SELECTOR;
  if (kind === 'selectors' || kind === 'texts') {
    if (!Array.isArray(value) || value.length > MAX_LIST) return undefined;
    const strings = value.filter(
      (item): item is string => typeof item === 'string' && item.length <= limit,
    );
    return strings;
  }
  return typeof value === 'string' && value.length <= limit ? value : undefined;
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

  const { inputValue } = value;
  if (value.type !== 'type' || inputValue === undefined) return { type: value.type, params };
  if (typeof inputValue !== 'string' || inputValue.length > MAX_STRING) return null;
  return { type: value.type, params, inputValue };
}
