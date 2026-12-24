import { eventElement, queryAll, searchRoots } from './dom';

/**
 * Which fields hold something that should not be written into a recording.
 *
 * `type="password"` alone misses three cases. A "show password" button turns
 * the field into plain text while it still holds the password, so a field that
 * has ever been a password stays one. Some pages do that by putting another
 * field in its place, so the one that took over is a password too. And a card
 * number, a one-time code or a PIN may never have been a password field; the
 * page says what it is through `autocomplete`, or by drawing dots over it.
 *
 * Masking costs the user one edit, or one "secret" checkbox, in the dashboard.
 */
const SENSITIVE_AUTOCOMPLETE = new Set([
  'current-password',
  'new-password',
  'one-time-code',
  'cc-number',
  'cc-csc',
]);

type Field = HTMLInputElement | HTMLTextAreaElement;

const isField = (target: Element | null): target is Field =>
  target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;

/** Fields found to be sensitive, which they stay whatever the page makes of them. */
const known = new WeakSet<Element>();

/** Whether what `el` holds should stay out of the recording, selectors included. */
export function isSensitive(el: Element): boolean {
  if (known.has(el)) return true;
  if (!isField(el)) return false;
  if (el.type === 'password' || isDotted(el)) {
    known.add(el);
    return true;
  }
  const tokens = (el.getAttribute('autocomplete') ?? '').toLowerCase().split(/\s+/);
  return tokens.some((token) => SENSITIVE_AUTOCOMPLETE.has(token));
}

/** Whether the page draws dots in place of the text, as `type="password"` does. */
function isDotted(field: Field): boolean {
  const drawnAs = getComputedStyle(field).getPropertyValue('-webkit-text-security');
  return drawnAs !== '' && drawnAs !== 'none';
}

/** A password field, as it was the last time the person did something with it in view. */
interface Seen {
  readonly field: HTMLInputElement;
  readonly parent: ParentNode | null;
  readonly names: readonly string[];
  readonly value: string;
}

/** What tells one field from another to the page's code and to the person. */
function namesOf(field: Field): string[] {
  const label = field.labels?.[0]?.textContent ?? field.getAttribute('aria-label') ?? '';
  return [field.id, field.name, label.trim(), field.placeholder].filter(Boolean);
}

/** Follows the password fields of a page, to know them after the page changed them. */
export class SensitiveFields {
  readonly #root: Document;
  #seen: readonly Seen[] = [];

  constructor(root: Document) {
    this.#root = root;
    // Catches a field that changes its type, whoever does it and whenever.
    new MutationObserver((records) => {
      for (const { target, oldValue } of records) {
        if (target instanceof Element && oldValue?.toLowerCase() === 'password') {
          known.add(target);
        }
      }
    }).observe(root, {
      subtree: true,
      attributes: true,
      attributeFilter: ['type'],
      attributeOldValue: true,
    });
    // A field put in the place of another has no history of its own. The person
    // asks for it with a click or a key, so look before the page gets that.
    const early = { capture: true, passive: true };
    root.addEventListener('pointerdown', () => this.#look(), early);
    root.addEventListener(
      'keydown',
      ({ key, metaKey, ctrlKey }) => {
        // The keys that press a button, or that a page can have a shortcut on.
        if (key === 'Enter' || key === ' ' || metaKey || ctrlKey) this.#look();
      },
      early,
    );
    // And decide about a field before typing in it makes it look like no other.
    root.addEventListener(
      'focusin',
      (event) => {
        const el = eventElement(event);
        if (isField(el)) this.has(el);
      },
      early,
    );
  }

  has(field: Field): boolean {
    if (isSensitive(field)) return true;
    if (!this.#replacesPassword(field)) return false;
    known.add(field);
    return true;
  }

  /** Note the password fields in view, and keep the ones that were: another may have their place. */
  #look(): void {
    const roots = searchRoots(this.#root);
    const fields = queryAll(roots, 'input[type="password"]') as HTMLInputElement[];
    for (const field of fields) known.add(field);
    const inView = fields.filter((field) => field.checkVisibility());
    this.#seen = [
      ...this.#seen.filter(({ field }) => !inView.includes(field)),
      ...inView.map((field) => ({
        field,
        parent: field.parentNode,
        names: namesOf(field),
        value: field.value,
      })),
    ];
  }

  /** Whether this field took over from a password field that was in view and is not any more. */
  #replacesPassword(field: Field): boolean {
    const names = namesOf(field);
    return this.#seen.some(
      (seen) =>
        !seen.field.checkVisibility() &&
        (seen.parent === field.parentNode ||
          seen.names.some((name) => names.includes(name)) ||
          (seen.value !== '' && seen.value === field.value)),
    );
  }
}
