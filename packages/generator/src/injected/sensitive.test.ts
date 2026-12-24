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

  describe('a field that takes the place of a password field', () => {
    /** The person presses something, and the page answers by showing the password. */
    function show(html: string, change: () => void): HTMLInputElement {
      document.body.innerHTML = html;
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      change();
      const shown = document.querySelector<HTMLInputElement>('input[type="text"]');
      if (!shown) throw new Error('nothing took its place');
      return shown;
    }
    const swap = (html: string) => () => {
      const password = document.querySelector('input[type="password"]');
      if (password) password.outerHTML = html;
    };

    it('is one too, in the same place or under the same name', () => {
      for (const [password, text] of [
        ['<p><input type="password"></p>', '<input type="text">'],
        ['<input type="password" name="pw">', '<p><input type="text" name="pw"></p>'],
        ['<input type="password" placeholder="Pw">', '<p><input type="text" placeholder="Pw"></p>'],
      ] as const) {
        expect(fields.has(show(password, swap(text))), text).toBe(true);
      }
    });

    it('is one too when it holds the same text, whatever is typed after that', () => {
      document.body.innerHTML = '<input type="password">';
      const [password] = document.getElementsByTagName('input');
      if (password) password.value = 'open';
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      document.body.innerHTML = '<p><input type="text"></p>';
      const [shown] = document.getElementsByTagName('input');
      if (!shown) throw new Error('nothing took its place');
      shown.value = 'open';
      shown.dispatchEvent(new Event('focusin', { bubbles: true }));
      shown.value = 'open sesame';
      expect(fields.has(shown)).toBe(true);
    });

    it('is one too when both were there and the page switches between them', () => {
      const shown = show('<input type="password"><input type="text" style="display:none">', () => {
        const [password, text] = document.querySelectorAll('input');
        password?.style.setProperty('display', 'none');
        text?.style.setProperty('display', 'block');
      });
      expect(fields.has(shown)).toBe(true);
    });

    it('is one too with another password field still in view', () => {
      const shown = show(
        '<p><input type="password" name="new"></p><p><input type="password" name="again"></p>',
        swap('<input type="text" name="new">'),
      );
      // Pressing the field that took over is what gives it the focus.
      shown.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      expect(fields.has(shown)).toBe(true);
    });

    it('is not one while the password field is still in view', () => {
      const beside = show('<input type="text"><input type="password">', () => {});
      expect(fields.has(beside)).toBe(false);
    });

    it('is not one when the password field never was in view', () => {
      const before = show(
        '<input type="text"><input type="password" style="display:none">',
        () => {},
      );
      expect(fields.has(before)).toBe(false);
    });

    it('is not one when it is another field, elsewhere', () => {
      const next = show('<form><input type="password" name="pw"></form>', () => {
        document.body.innerHTML = '<form><input type="text" name="company"></form>';
      });
      expect(fields.has(next)).toBe(false);
    });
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
