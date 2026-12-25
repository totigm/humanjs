import { describe, expect, it } from 'vitest';
import { hideSecrets } from './index';

describe('hideSecrets', () => {
  it('returns the outline as it is when there is nothing to hide', () => {
    const outline = '- heading "Welcome" [level=1]\n- textbox "Name": ada';
    expect(hideSecrets(outline, [])).toBe(outline);
    expect(hideSecrets(outline, ['', '  '])).toBe(outline);
  });

  it('hides a password that contains another one whole', () => {
    const outline = '- textbox "Old": horse\n- textbox "New": horse-battery';
    expect(hideSecrets(outline, ['horse', 'horse-battery'])).toBe(
      '- textbox "Old": ••••••••\n- textbox "New": ••••••••',
    );
  });

  it('treats a password as text, not as a pattern', () => {
    const outline = '- textbox "Password": a.*b$1\n- text: aXXb';
    expect(hideSecrets(outline, ['a.*b$1'])).toBe('- textbox "Password": ••••••••\n- text: aXXb');
  });

  it('does not take every letter out of the page for a half-typed one', () => {
    const outline = [
      '- heading "a banana"',
      '- textbox "Password": a',
      '- textbox "With hint":',
      '  - /placeholder: a hint',
      '  - text: a',
    ].join('\n');
    expect(hideSecrets(outline, ['a'])).toBe(
      [
        '- heading "a banana"',
        '- textbox "Password": ••••••••',
        '- textbox "With hint":',
        '  - /placeholder: a hint',
        '  - text: ••••••••',
      ].join('\n'),
    );
  });
});
