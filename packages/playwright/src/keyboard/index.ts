/// <reference lib="dom" />

import { type Personality, planTypeKeystrokes, type Rng } from '@humanjs/core';
import type { Locator, Page } from 'playwright';
import type { Speed } from '../index';
import { type EnteredField, enterField } from '../internal/caret';
import { computeDwellTime, createPacer, sleep, speedModeFactor } from '../internal/timing';

/** Runtime dependencies for a humanized keyboard action. */
export interface KeyboardContext {
  readonly page: Page;
  readonly personality: Personality;
  readonly rng: Rng;
  readonly speed: Speed;
  /** Called once the field exists and has focus, before any text reaches it. */
  readonly beforeInput?: (field: Locator) => Promise<void>;
}

/** Result of a typing action, returned to the caller for observability. */
export interface TypeResult {
  /** Number of characters in the input string. */
  readonly characters: number;
  /** Number of typos injected (with or without correction). */
  readonly typos: number;
  /** Number of typo corrections via Backspace. */
  readonly corrections: number;
}

/**
 * Executes a humanized typing pass over `value` on `target`.
 *
 * Planning (which keys to press, with what delays, in what order) is delegated
 * to `@humanjs/core`'s `planTypeKeystrokes`. This module is the thin Playwright
 * dispatcher: it focuses the target, walks the plan, and chooses the best
 * Playwright API per key:
 *
 *  - Named keys (`Enter`, `Backspace`, `Tab`) and ASCII chars: `keyboard.press`
 *    — fires keydown/press/up, so handlers (autocomplete, validation) run.
 *  - Other characters: `keyboard.insertText` — fires `input` events but
 *    not keyboard events, since `keyboard.press` is keyboard-layout-aware
 *    and can't reliably synthesize characters like `é` or `🎉` on every layout.
 *
 * In `speed: 'instant'`, the whole humanized loop is bypassed in favor of
 * `keyboard.type(value)` — events still fire, humanization is skipped. Not
 * `locator.pressSequentially()`, whose errors repeat the text: errors reach
 * plugins and recordings, and typed text does not.
 *
 * What the text means does not depend on the speed. A line break is one press
 * of Enter, however it is written, and a tab is the Tab key: it moves the
 * focus, and the rest of the text goes wherever that lands. Text the field
 * already holds stays in front of it; see {@link prepareFocusingClick}.
 *
 * Fields that take a value and not text, like a date, are filled instead; see
 * {@link fillWholeValue}.
 */
export async function executeType(
  target: Locator | string,
  text: string,
  ctx: KeyboardContext,
): Promise<TypeResult> {
  const locator = typeof target === 'string' ? ctx.page.locator(target) : target;

  if (text.length === 0) {
    return { characters: 0, typos: 0, corrections: 0 };
  }

  const { type } = await enter(locator);
  if (PICKED_TYPES.has(type)) {
    await fillWholeValue(locator, type, text, ctx);
    return { characters: text.length, typos: 0, corrections: 0 };
  }
  await ctx.beforeInput?.(locator);

  if (ctx.speed === 'instant') {
    // Up to the first tab the text belongs to this field; after it, to whatever
    // the tab moves on to. `keyboard.type` would insert the tab instead, and
    // press Enter twice for a `\r\n`.
    const [value = '', ...nextFields] = text.replace(/\r\n?/g, '\n').split('\t');
    await ctx.page.keyboard.type(value);
    for (const next of nextFields) {
      await ctx.page.keyboard.press('Tab');
      await ctx.page.keyboard.type(next);
    }
    return { characters: text.length, typos: 0, corrections: 0 };
  }

  const plan = planTypeKeystrokes(text, ctx.personality.typing, ctx.rng, {
    personalitySpeed: ctx.personality.speed,
    speedFactor: speedModeFactor(ctx.speed),
  });

  let typos = 0;
  let corrections = 0;
  const pace = createPacer();

  for (const step of plan) {
    await pace(step.delayBeforeMs);
    await dispatchKey(ctx.page, step.key);
    if (step.isTypo) typos++;
    if (step.isCorrection) corrections++;
  }
  noteKey(ctx.page);

  return { characters: text.length, typos, corrections };
}

/**
 * Dispatches a single planned key. Printable ASCII — a character, or the name
 * of a key (`Enter`, `Backspace`) — uses the layout-aware `keyboard.press`.
 * Anything else falls back to `insertText`, whole, so the adapter works on any
 * keyboard layout, at the cost of skipping per-key events.
 */
async function dispatchKey(page: Page, key: string): Promise<void> {
  if (/^[ -~]+$/.test(key)) {
    await page.keyboard.press(key);
  } else {
    await page.keyboard.insertText(key);
  }
}

/**
 * The `<input>` types whose value is picked, not written, and how HTML writes
 * one. The browser draws a date as separate day, month and year parts, in the
 * order of its own locale, and hands typed keys to one part at a time:
 * `2026-02-02` comes out as another date. A color has nowhere to type at all.
 */
const PICKED_TYPES: ReadonlyMap<string, string> = new Map([
  ['date', '2026-02-02'],
  ['time', '13:45'],
  ['month', '2026-02'],
  ['week', '2026-W06'],
  ['datetime-local', '2026-02-02T13:45'],
  ['color', '#ff8800'],
]);

/**
 * Gives a field its value in one go, replacing the one it has.
 *
 * A browser given a value the field cannot take drops it, and leaves the field
 * empty. Playwright used to throw on that and since 1.66 does not. So it is
 * tried out first, on a field of the same type that is not on the page. No
 * error from here repeats the value, for the reason in {@link executeType}.
 */
async function fillWholeValue(
  locator: Locator,
  type: string,
  value: string,
  ctx: KeyboardContext,
): Promise<void> {
  const isTaken = await locator.evaluate(
    (el, trial) => {
      const field = el.ownerDocument.createElement('input');
      field.type = trial.type;
      field.value = trial.value;
      // A color is never empty; one it cannot read becomes black.
      return trial.type === 'color'
        ? field.value !== '#000000' || trial.value === '#000000'
        : field.value !== '';
    },
    { type, value },
  );
  if (!isTaken) {
    throw new Error(
      `Malformed value for a ${type} input. Write it the way HTML does, like ` +
        `${PICKED_TYPES.get(type)}. The field was left as it was.`,
    );
  }

  await ctx.beforeInput?.(locator);
  try {
    await locator.fill(value);
    noteKey(ctx.page);
  } catch (error) {
    // Playwright writes the value into the call log, which its errors carry as
    // a `log` and as part of the message.
    if (error instanceof Error) {
      const withoutValue = (line: string) => line.replaceAll(value, '…');
      error.message = withoutValue(error.message);
      if (error.stack) error.stack = withoutValue(error.stack);
      if ('log' in error && Array.isArray(error.log)) error.log = error.log.map(withoutValue);
    }
    throw error;
  }
}

/**
 * Makes the click that focuses a field for `type` or `paste` leave the caret
 * at the end of what the field holds, rather than in the middle of it. Call it
 * right before that click.
 */
export async function prepareFocusingClick(
  target: Locator | string,
  ctx: Pick<KeyboardContext, 'page'>,
): Promise<void> {
  const locator = typeof target === 'string' ? ctx.page.locator(target) : target;
  await locator.evaluate(enterField, 'press' as const);
}

/**
 * The step between that click and the text: sees to it that the keys go to the
 * field, and that it takes them. A read-only one is waited for, as Playwright
 * waits for a disabled one, and then fails the action.
 */
async function enter(locator: Locator): Promise<EnteredField> {
  const field = await locator.evaluate(enterField, 'pressed' as const);
  if (field.isReadOnly) {
    const element = await locator.elementHandle();
    await element?.waitForElementState('editable');
    await element?.dispose();
  }
  if (!field.hasFocus) await locator.focus();
  return field;
}

/** Result of a paste action. */
export interface PasteResult {
  /** Length of the pasted value. */
  readonly characters: number;
}

/**
 * Inserts `value` into the target without per-character timing — the Cmd-V
 * semantic. The implicit click before insertion follows the same pattern as
 * `executeType`: a real user clicks the field, then pastes; they don't
 * teleport-focus a field. The click is driven by the caller (`human.paste`
 * in the factory) so this executor is keyboard-only.
 *
 * Uses `page.keyboard.insertText` rather than synthesizing a paste event —
 * the goal is "the value lands in the field instantly," not "fire the page's
 * paste handler." If a user needs paste-event semantics, they can call
 * `human.press('Mod+V')` after setting clipboard contents themselves.
 *
 * The same at every speed — paste is already instant by nature; there's nothing
 * to humanize about the timing.
 */
export async function executePaste(
  target: Locator | string,
  value: string,
  ctx: KeyboardContext,
): Promise<PasteResult> {
  if (value.length === 0) return { characters: 0 };
  const locator = typeof target === 'string' ? ctx.page.locator(target) : target;
  const { type } = await enter(locator);
  if (PICKED_TYPES.has(type)) {
    await fillWholeValue(locator, type, value, ctx);
    return { characters: value.length };
  }
  await ctx.beforeInput?.(locator);
  await ctx.page.keyboard.insertText(value);
  noteKey(ctx.page);
  return { characters: value.length };
}

/**
 * Clears a text field the way a person does: select-all, a beat, then delete —
 * a real keyboard gesture, not a programmatic value reset. The implicit click
 * that focuses the field is driven by the caller (`human.clear` in the
 * factory), same pattern as `executeType` / `executePaste`, so this executor
 * is keyboard-only.
 *
 * The select-all chord is platform-aware (`Meta+A` on macOS, `Control+A`
 * elsewhere) via the same resolver `human.press` uses, then `Delete` clears the
 * selection. Works for inputs, textareas, and contenteditable. Two kinds of
 * target need another gesture: in part of an editor the chord would select all
 * of it, and in a date only the part of it the caret is in.
 *
 * In `speed: 'instant'`, delegates to Playwright's native `locator.clear()`
 * (focus + actionability + value reset) — no visible gesture, same as the rest
 * of instant mode.
 */
export async function executeClear(target: Locator | string, ctx: KeyboardContext): Promise<void> {
  const locator = typeof target === 'string' ? ctx.page.locator(target) : target;

  const { type, isEditorPart, isEmpty } = await enter(locator);
  // Delete, with nothing selected, takes from the paragraph after this one.
  if (isEditorPart && isEmpty) return;
  if (ctx.speed === 'instant') {
    await locator.clear();
    return;
  }

  const isPicked = PICKED_TYPES.has(type);
  // Select all, then delete the selection — the human "wipe the field" gesture.
  if (isEditorPart) await locator.selectText();
  else if (!isPicked) await ctx.page.keyboard.press(resolveChord('Mod+A'));
  // A short beat so the selection visibly registers before it's deleted,
  // scaled by personality + speed like the other humanized dwells.
  const beatMs = computeDwellTime(
    ctx.personality.dwell.preClickMs,
    ctx.personality.dwell.preClickJitter,
    ctx.personality,
    ctx.speed,
    ctx.rng,
  );
  if (beatMs > 0) await sleep(beatMs);
  if (isPicked) await locator.clear();
  else await ctx.page.keyboard.press('Delete');
  noteKey(ctx.page);
}

/**
 * Modifier tokens accepted in a `human.press()` chord. `Mod` and `CmdOrCtrl` /
 * `CommandOrControl` are the magic auto-mapping tokens (Meta on Mac,
 * Control elsewhere). The rest are literal — they always resolve to the
 * keycode they name, on every platform.
 *
 * Canonical-case names are listed here for IntelliSense; the runtime
 * parser is case-insensitive, so `'cmd+s'` and `'CMD+S'` work too — they
 * just won't autocomplete.
 */
export type KeyModifier =
  | 'Mod'
  | 'CmdOrCtrl'
  | 'CommandOrControl'
  | 'Cmd'
  | 'Command'
  | 'Meta'
  | 'Win'
  | 'Super'
  | 'Ctrl'
  | 'Control'
  | 'Alt'
  | 'Option'
  | 'Opt'
  | 'Shift';

/** The letter keys, named the way shortcuts are written. */
type Letter =
  | 'A'
  | 'B'
  | 'C'
  | 'D'
  | 'E'
  | 'F'
  | 'G'
  | 'H'
  | 'I'
  | 'J'
  | 'K'
  | 'L'
  | 'M'
  | 'N'
  | 'O'
  | 'P'
  | 'Q'
  | 'R'
  | 'S'
  | 'T'
  | 'U'
  | 'V'
  | 'W'
  | 'X'
  | 'Y'
  | 'Z';

/**
 * The canonical key names that autocomplete in a `KeyOrChord`. Mirrors
 * Playwright's accepted key vocabulary, plus a few common synonyms.
 * CamelCase names (`ArrowDown`, `PageUp`) are listed in their canonical
 * form — `normalizeKey` preserves case from the input, so what you type is
 * what gets dispatched.
 *
 * Not exhaustive: every other Playwright key (less-common Numpad keys,
 * `BracketLeft`, locale-specific keys, etc.) is outside the typed union
 * and needs a cast at the call site (`'BracketLeft' as KeyOrChord`). The
 * runtime parser handles them — the type just doesn't enumerate them,
 * because adding a `(string & {})` escape hatch would collapse TypeScript's
 * template-literal IntelliSense for the chord autocompletes.
 */
export type KeyName =
  | Letter
  // Digits
  | '0'
  | '1'
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9'
  // Symbols
  | '+'
  // Function keys
  | 'F1'
  | 'F2'
  | 'F3'
  | 'F4'
  | 'F5'
  | 'F6'
  | 'F7'
  | 'F8'
  | 'F9'
  | 'F10'
  | 'F11'
  | 'F12'
  // Navigation
  | 'ArrowUp'
  | 'ArrowDown'
  | 'ArrowLeft'
  | 'ArrowRight'
  | 'PageUp'
  | 'PageDown'
  | 'Home'
  | 'End'
  // Editing & control
  | 'Enter'
  | 'Tab'
  | 'Escape'
  | 'Space'
  | 'Backspace'
  | 'Delete'
  | 'Insert'
  // Lock & system keys
  | 'CapsLock'
  | 'NumLock'
  | 'ScrollLock'
  | 'PrintScreen'
  | 'Pause';

/**
 * Strings accepted by `human.press(key)`:
 *
 *  - A bare known key: `'Enter'`, `'F4'`, `'ArrowDown'`, `'S'`, …
 *  - A lower-case letter, on its own: `'s'`. On its own a letter is a
 *    character, so `'s'` and `'S'` type different things; in a chord it names
 *    a key, and the canonical spelling is the capital.
 *  - One known modifier + a known key: `'Mod+S'`, `'Shift+ArrowDown'`, …
 *  - Two known modifiers + a known key: `'Mod+Shift+P'`, `'Ctrl+Alt+Tab'`, …
 *
 * Every member of the union is a fully-enumerated literal, which is what
 * makes IDE autocomplete work — type `'Shift+'` and you get every
 * `Shift+<key>` combination as a completion. Adding a `(string & {})`
 * escape hatch anywhere would collapse that down to a single wide
 * template member, killing the completion list.
 *
 * Modifier typos (`'Mosd+S'`) and uncommon-key typos (`'Mod+BraketLeft'`)
 * are both TS errors at the call site — the closed sets on both sides
 * give you compile-time protection that Playwright's plain `string` key
 * type can't.
 *
 * **Escape hatch for uncommon keys.** Less-common Playwright keys
 * (`'BracketLeft'`, `'NumpadAdd'`, locale-specific keys, …) and 3+
 * modifier chords (`'Ctrl+Shift+Alt+K'`) aren't in the union and need a
 * cast at the call site:
 *
 * ```ts
 * await human.press('Mod+BracketLeft' as KeyOrChord);
 * await human.press('Ctrl+Shift+Alt+K' as KeyOrChord);
 * ```
 *
 * The runtime parser handles these fine — the cast just acknowledges
 * "I'm using a key outside the autocomplete vocabulary." If you find
 * yourself casting often for a specific key, propose adding it to
 * `KeyName` in a PR.
 *
 * Lowercase modifiers (`'mod+s'`) also don't typecheck even though the
 * runtime accepts them — TS-strict steers users toward the canonical
 * casing, which keeps key strings consistent across a codebase.
 */
export type KeyOrChord =
  | KeyName
  | Lowercase<Letter>
  | `${KeyModifier}+${KeyName}`
  | `${KeyModifier}+${KeyModifier}+${KeyName}`;

/** Result of a `press` action. */
export interface PressResult {
  /** The exact chord that was dispatched (after Mod-resolution). */
  readonly dispatched: string;
}

/**
 * Dispatches a single key or keyboard chord — `'Tab'`, `'Enter'`, `'Mod+S'`,
 * `'Cmd+Shift+P'`, `'Ctrl+C'`, …
 *
 * Parses the input into zero-or-more modifiers + a final key, normalizes
 * aliases, then dispatches via `page.keyboard.press()` which uses
 * Playwright's standard `Modifier+Key` syntax (or just `Key` for bare keys).
 *
 * Modifier rules:
 *
 *  - `Mod` / `CmdOrCtrl` / `CommandOrControl` → magic: becomes `Meta` on
 *    macOS, `Control` elsewhere. The right token for cross-platform app
 *    shortcuts. All three are aliases; `Mod` is shortest, the others come
 *    from the Electron / Mousetrap convention.
 *  - `Cmd` / `Command` / `Meta` / `Win` / `Super` → literal `Meta` keycode.
 *    Same physical key on every OS (Command on Mac, Windows key on Windows,
 *    Super on Linux). Note: this does NOT auto-translate to Control.
 *  - `Ctrl` / `Control` → literal Control. Stays Control on every OS, so
 *    Mac-specific things like terminal Ctrl+C still work.
 *  - `Alt` / `Option` / `Opt` → literal Alt.
 *  - `Shift` → literal Shift.
 *
 * Modifier names are case-insensitive.
 *
 * Letters:
 *
 *  - On its own, a letter is the character it is: `'a'` types `a`, `'A'` types
 *    `A`.
 *  - In a chord it names a key, whatever its case, and the page sees what a
 *    keyboard would send: `event.key` is `'s'` for `Mod+S`, and `'S'` only
 *    when `Shift` is part of the chord.
 *
 * The plus key is written as it is: `'+'`, `'Mod++'`.
 *
 * @example
 * ```ts
 * await human.press('Tab');                // bare key
 * await human.press('Enter');              // bare key
 * await human.press('Mod+S');              // cross-platform save
 * await human.press('Cmd+Shift+P');        // literal Meta+Shift+P
 * await human.press('Control+C');          // literal Ctrl+C
 * await human.press('Mod++');              // zoom in
 * ```
 *
 * A key that comes right after another waits for the time the personality takes
 * between two keys of a word: two in the same instant is something no hand
 * does, and a page that needs a moment to handle the first misses the second.
 * The wait counts from the last key, so there is none left after a click or a
 * pause, and none at all in `speed: 'instant'`.
 *
 * `ctx.rng` is a stream of its own for these. One draw per press, whether or
 * not there is anything to wait for: that depends on the clock.
 */
export async function executePress(key: KeyOrChord, ctx: KeyboardContext): Promise<PressResult> {
  const dispatched = resolveChord(key);
  if (ctx.speed !== 'instant') {
    const { baseDelayMs, delayJitter } = ctx.personality.typing;
    const gap = computeDwellTime(baseDelayMs, delayJitter, ctx.personality, ctx.speed, ctx.rng);
    const last = lastKeyAt.get(ctx.page) ?? Number.NEGATIVE_INFINITY;
    await sleep(last + gap - performance.now());
  }
  await ctx.page.keyboard.press(dispatched);
  noteKey(ctx.page);
  return { dispatched };
}

/** When the last key was sent to each page, for the gap to the next one. */
const lastKeyAt = new WeakMap<Page, number>();

/** To be called at the end of an action that a person ends on a key. */
function noteKey(page: Page): void {
  lastKeyAt.set(page, performance.now());
}

/**
 * Parses the user-facing key string and resolves it to Playwright's
 * canonical `Modifier+...+Key` form (or just `Key` for bare keys), with
 * `Mod` mapped per platform and aliases normalized.
 *
 * Exported for the test suite — not part of the public API.
 */
export function resolveChord(key: KeyOrChord): string {
  // Narrow to plain string for the parser — `KeyOrChord` is a wide template
  // literal union and TS can't always infer the callbacks' parameter type
  // from `.split()` when the input is the full union shape.
  const chord = (key as string).trim();
  // `+` separates keys and is one: alone, or last and right after a separator,
  // it is the key.
  const isPlus = /^\+$|[^+\s]\s*\+\s*\+$/.test(chord);
  const parts = (isPlus ? chord.slice(0, -1) : chord)
    .split('+')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (isPlus) parts.push('+');

  const keyToken = parts.pop();
  if (keyToken === undefined) {
    throw new Error(`Invalid key: ${JSON.stringify(key)} — empty or only separators`);
  }

  const modifiers: string[] = [];
  for (const token of parts) {
    const resolved = resolveModifier(token);
    if (resolved === null) {
      throw new Error(
        `Invalid key modifier: ${JSON.stringify(token)} in ${JSON.stringify(key)}. ` +
          `Use one of: Mod/CmdOrCtrl/CommandOrControl, Cmd/Command/Meta/Win/Super, Ctrl/Control, Alt/Option/Opt, Shift.`,
      );
    }
    modifiers.push(resolved);
  }

  return [...modifiers, normalizeKey(keyToken, modifiers)].join('+');
}

/**
 * Normalizes a modifier alias to Playwright's canonical name. Returns `null`
 * if the input isn't a known modifier — the caller then throws with a useful
 * message instead of letting Playwright fail with a cryptic error downstream.
 */
function resolveModifier(token: string): string | null {
  const lower = token.toLowerCase();
  switch (lower) {
    case 'mod':
    case 'cmdorctrl':
    case 'commandorcontrol':
      return isMac() ? 'Meta' : 'Control';
    case 'cmd':
    case 'command':
    case 'meta':
    case 'win':
    case 'super':
      return 'Meta';
    case 'ctrl':
    case 'control':
      return 'Control';
    case 'alt':
    case 'option':
    case 'opt':
      return 'Alt';
    case 'shift':
      return 'Shift';
    default:
      return null;
  }
}

/**
 * Normalizes the final key in a chord.
 *
 * A single character on its own is left as it is: Playwright takes `'a'` and
 * `'A'` as the characters to type. Held with a modifier it is a key, and a
 * keyboard sends the lower-case letter unless Shift is one of them — a page
 * that compares `event.key` with `'s'` has to see `'s'`, however the shortcut
 * was spelled.
 *
 * Multi-character keys get their first letter upper-cased but **keep the
 * rest of their case** — Playwright's canonical key names are CamelCase
 * (`ArrowDown`, `PageUp`, `KeyA`, `BracketLeft`, `NumpadAdd`), and
 * lowercasing the tail would mangle them into `Arrowdown` / `Pageup` /
 * etc., which Playwright doesn't recognize.
 *
 * Single-word keys (`Tab`, `Enter`, `Escape`) still title-case correctly
 * with this rule: their tail is already lowercase, so preserving it is
 * the same as lowercasing it.
 */
function normalizeKey(key: string, modifiers: readonly string[]): string {
  if (key.length === 1) {
    if (modifiers.length === 0) return key;
    return modifiers.includes('Shift') ? key.toUpperCase() : key.toLowerCase();
  }
  return key.charAt(0).toUpperCase() + key.slice(1);
}

/**
 * Platform detection for the `Mod` token. Node-only check; runs at chord-
 * resolution time (not at module load) so tests that need to simulate a
 * different platform can stub `process.platform` first.
 */
function isMac(): boolean {
  return process.platform === 'darwin';
}
