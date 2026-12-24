// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { SensitiveFields } from './sensitive';

describe('SensitiveFields', () => {
  let fields: SensitiveFields;

  beforeEach(() => {
    document.body.innerHTML = '';
    fields = new SensitiveFields(document);
  });

  function field(html: string): HTMLInputElement {
    document.body.innerHTML = html;
    return document.querySelector('input,textarea') as HTMLInputElement;
  }

  it('covers password fields', () => {
    expect(fields.has(field('<input type="password">'))).toBe(true);
    expect(fields.has(field('<input type="PASSWORD">'))).toBe(true);
  });

  it('remembers a password field after its text is shown', async () => {
    const input = field('<input type="password">');
    input.setAttribute('type', 'text');
    // Mutation records are delivered in a microtask.
    await Promise.resolve();
    expect(fields.has(input)).toBe(true);
  });

  it('covers what the page declares as a credential or a card', () => {
    for (const token of [
      'current-password',
      'new-password',
      'one-time-code',
      'cc-number',
      'cc-csc',
    ]) {
      expect(fields.has(field(`<input type="text" autocomplete="${token}">`))).toBe(true);
    }
    expect(fields.has(field('<input autocomplete="section-pay billing CC-Number">'))).toBe(true);
  });

  it('leaves ordinary fields alone', () => {
    expect(fields.has(field('<input type="text">'))).toBe(false);
    expect(fields.has(field('<input type="email" autocomplete="email">'))).toBe(false);
    expect(fields.has(field('<input autocomplete="cc-name">'))).toBe(false);
    expect(fields.has(field('<textarea></textarea>'))).toBe(false);
  });
});
