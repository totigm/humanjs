/// <reference lib="dom" />

/**
 * The accessibility outline behind `human.outline()`, without passwords.
 *
 * Playwright's snapshot gives the current value of every text field, and a
 * password field is one of them. An outline is made to be read by a model or
 * kept in a log, where a screenshot would only have shown dots. So the
 * values of password fields are replaced here with the same thing a person
 * sees.
 */

import type { Locator } from 'playwright';

/** Always the same length, so that it does not tell the password's. */
const HIDDEN = '••••••••';

/**
 * From this length on a password is removed wherever it appears: elements
 * that take their name from their content (a table row, a button) repeat the
 * value of a field inside them. A shorter one is most likely half-typed, and
 * taking every "a" out of the page would destroy the outline to protect
 * nothing, so only the field's own value is replaced.
 */
const MIN_LENGTH_TO_REMOVE_EVERYWHERE = 4;

/** The accessibility outline of `locator`, as YAML. */
export async function executeOutline(locator: Locator): Promise<string> {
  // On both sides of the snapshot, because someone may be typing.
  const before = await locator.evaluate(passwordsIn);
  const outline = await locator.ariaSnapshot();
  const after = await locator.evaluate(passwordsIn);
  return hidePasswords(outline, [...before, ...after]);
}

/**
 * Values of the password fields in `root`, open shadow roots included, since
 * the snapshot goes into those too. `autocomplete` counts as well as `type`:
 * a "show password" toggle turns the field into `type="text"`.
 *
 * Runs in the browser via `locator.evaluate`, so it has to be self-contained.
 */
function passwordsIn(root: Element): string[] {
  const values: string[] = [];
  const visit = (element: Element): void => {
    if (
      element instanceof HTMLInputElement &&
      element.value !== '' &&
      (element.type === 'password' ||
        /(?:^|\s)(?:current|new)-password(?:\s|$)/i.test(element.autocomplete))
    ) {
      values.push(element.value);
    }
    element.shadowRoot?.querySelectorAll('*').forEach(visit);
  };
  visit(root);
  root.querySelectorAll('*').forEach(visit);
  return values;
}

/** Replaces every appearance of `passwords` in `outline`. */
export function hidePasswords(outline: string, passwords: readonly string[]): string {
  const values = [...new Set(passwords.map(asSnapshotText))]
    .filter((value) => value !== '')
    // Longest first: one password may be the beginning of another.
    .sort((a, b) => b.length - a.length);

  let hidden = outline;
  for (const value of values) {
    const spellings = spellingsOf(value).map(escapeRegExp).join('|');
    const pattern =
      value.length >= MIN_LENGTH_TO_REMOVE_EVERYWHERE
        ? new RegExp(spellings, 'g')
        : // `- textbox "Name": value`, or the `- text: value` line under a
          // field that has more to say about itself.
          new RegExp(`(?<=^\\s*- (?:'?textbox.*|text): "?)(?:${spellings})(?="?$)`, 'gm');
    hidden = hidden.replace(pattern, HIDDEN);
  }
  return hidden;
}

/** `value` with its whitespace collapsed, as Playwright puts it in a snapshot. */
function asSnapshotText(value: string): string {
  return value
    .replace(/[\u200b\u00ad]/g, '')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * The ways YAML may write `value`: as it is, inside double quotes, and
 * either of those in a key that is itself in single quotes.
 */
function spellingsOf(value: string): string[] {
  const plain = [value, JSON.stringify(value).slice(1, -1)];
  const spellings = [...plain, ...plain.map((text) => text.replaceAll("'", "''"))];
  return [...new Set(spellings)].sort((a, b) => b.length - a.length);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
