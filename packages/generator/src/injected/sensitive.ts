/**
 * Which fields hold something that should not be written into a recording.
 *
 * `type="password"` alone misses three cases. A "show password" button turns
 * the field into plain text while it still holds the password, so a field that
 * has ever been a password stays one. Some pages do that by putting another
 * field in its place, so the one that took over is a password too. And a card
 * number or a one-time code never was a password field; the page says what it
 * is through `autocomplete`.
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

const isField = (target: EventTarget | null): target is Field =>
  target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;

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

export class SensitiveFields {
  readonly #oncePassword = new WeakSet<Element>();
  readonly #root: Document;
  #seen: readonly Seen[] = [];

  constructor(root: Document) {
    this.#root = root;
    // Catches a field that changes its type, whoever does it and whenever.
    new MutationObserver((records) => {
      for (const { target, oldValue } of records) {
        if (target instanceof Element && oldValue?.toLowerCase() === 'password') {
          this.#oncePassword.add(target);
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
    root.addEventListener('keydown', () => this.#look(), early);
    // And decide about a field before typing in it makes it look like no other.
    root.addEventListener(
      'focusin',
      ({ target }) => {
        if (isField(target)) this.has(target);
      },
      early,
    );
  }

  has(field: Field): boolean {
    if (this.#oncePassword.has(field)) return true;
    if (field.type === 'password' || this.#replacesPassword(field)) {
      this.#oncePassword.add(field);
      return true;
    }
    const tokens = (field.getAttribute('autocomplete') ?? '').toLowerCase().split(/\s+/);
    return tokens.some((token) => SENSITIVE_AUTOCOMPLETE.has(token));
  }

  /** Note the password fields in view, and keep the ones that were: another may have their place. */
  #look(): void {
    const fields = [...this.#root.querySelectorAll<HTMLInputElement>('input[type="password"]')];
    for (const field of fields) this.#oncePassword.add(field);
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
