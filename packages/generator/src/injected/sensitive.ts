/**
 * Which fields hold something that should not be written into a recording.
 *
 * `type="password"` alone misses two cases. A "show password" button turns the
 * field into `type="text"` while it still holds the password, so a field that
 * has ever been a password stays one. And a card number or a one-time code
 * never was a password field; the page says what it is through `autocomplete`.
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

export class SensitiveFields {
  readonly #oncePassword = new WeakSet<Element>();

  constructor(root: Document) {
    // Catches the toggle itself, including one pressed before the field was
    // ever focused.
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
  }

  has(field: HTMLInputElement | HTMLTextAreaElement): boolean {
    if (field.type === 'password') this.#oncePassword.add(field);
    if (this.#oncePassword.has(field)) return true;
    const tokens = (field.getAttribute('autocomplete') ?? '').toLowerCase().split(/\s+/);
    return tokens.some((token) => SENSITIVE_AUTOCOMPLETE.has(token));
  }
}
