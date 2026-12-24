/// <reference lib="dom" />

/**
 * The accessibility outline behind `human.outline()`, without secrets.
 *
 * Playwright's snapshot gives the current value of every text field, and that
 * includes passwords, one-time codes and card numbers. An outline is made to
 * be read by a model or kept in a log. So the values of those fields are
 * replaced here with the dots a password shows on screen.
 */

import type { Locator } from 'playwright';
import { SECRET_FIELDS } from '../internal/secret-fields';

/** Always the same length, so that it does not tell the secret's. */
const HIDDEN = '••••••••';

/**
 * From this length on a secret is removed wherever it appears: elements that
 * take their name from their content (a table row, a button) repeat the value
 * of a field inside them. A shorter one is half-typed, or a card's security
 * code. Taking every "a" or "123" out of the page would destroy the outline,
 * so only the field's own value is replaced.
 */
const MIN_LENGTH_TO_REMOVE_EVERYWHERE = 4;

/** The accessibility outline of `locator`, as YAML. */
export async function executeOutline(locator: Locator): Promise<string> {
  // On both sides of the snapshot, because someone may be typing.
  const before = await locator.evaluate(secretsIn, SECRET_FIELDS);
  const outline = await locator.ariaSnapshot();
  const after = await locator.evaluate(secretsIn, SECRET_FIELDS);
  return hideSecrets(outline, [...before, ...after]);
}

/**
 * Values of the `secretFields` in `root`, open shadow roots included, since
 * the snapshot goes into those too.
 *
 * Runs in the browser via `locator.evaluate`, so it has to be self-contained.
 */
function secretsIn(root: Element, secretFields: string): string[] {
  const values: string[] = [];
  const visit = (element: Element): void => {
    if (
      (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) &&
      element.matches(secretFields)
    ) {
      values.push(element.value);
    }
    element.shadowRoot?.querySelectorAll('*').forEach(visit);
  };
  visit(root);
  root.querySelectorAll('*').forEach(visit);
  return values;
}

/** Replaces every appearance of `secrets` in `outline`. */
export function hideSecrets(outline: string, secrets: readonly string[]): string {
  const values = [...new Set(secrets.map(asSnapshotText))]
    .filter((value) => value !== '')
    // Longest first: one secret may be the beginning of another.
    .sort((a, b) => b.length - a.length);

  let hidden = outline;
  for (const value of values) {
    const spellings = spellingsOf(value).map(escapeRegExp).join('|');
    const pattern =
      value.length >= MIN_LENGTH_TO_REMOVE_EVERYWHERE
        ? new RegExp(spellings, 'g')
        : // `- textbox "Name": value`, or the `- text: value` line under a
          // field that has more to say about itself.
          new RegExp(
            `(?<=^\\s*- (?:'?(?:textbox|searchbox|combobox|spinbutton).*|text): "?)(?:${spellings})(?="?$)`,
            'gm',
          );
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
