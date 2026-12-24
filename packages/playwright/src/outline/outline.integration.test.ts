import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHuman, type Human } from '../index';

/**
 * Playwright decides how a password field reads in an accessibility
 * snapshot, and has changed it between versions. So this runs against a
 * real one, in the compatibility matrix too.
 */
let browser: Browser;
let page: Page;
let human: Human;

beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(() => browser.close());
beforeEach(async () => {
  page = await browser.newPage();
  human = await createHuman(page, { speed: 'instant', cursor: false });
});
afterEach(() => page.close());

const HIDDEN = '••••••••';

describe('human.outline() and passwords', () => {
  it('shows that a password field is filled, not with what', async () => {
    await page.setContent(`
      <label>Email <input value="ada@example.com"></label>
      <label>Password <input type="password"></label>
      <button>Sign in</button>`);
    expect(await human.outline()).not.toContain(HIDDEN);

    await human.type('input[type=password]', 'correct horse');
    const outline = await human.outline();
    expect(outline).toContain(`textbox "Password": ${HIDDEN}`);
    expect(outline).toContain('textbox "Email": ada@example.com');
    expect(outline).toContain('button "Sign in"');
    expect(outline).not.toContain('correct horse');
    // Asking for the field itself, or for a part of the page, is no different.
    expect(await human.outline('input[type=password]')).toBe(`- textbox "Password": ${HIDDEN}`);
  });

  it('keeps it out of the names other elements take from their content', async () => {
    await page.setContent(`
      <table><tr><td>Password</td><td><input type="password" value="tablecloth"></td></tr></table>
      <label>Show <input type="checkbox"> <input type="password" value="labelled!"></label>`);
    const outline = await human.outline();
    expect(outline).toContain(`row "Password ${HIDDEN}"`);
    expect(outline).toContain(`checkbox "Show ${HIDDEN}"`);
    expect(outline).not.toMatch(/tablecloth|labelled/);
  });

  it.each([[`don't: "9" \\ #x`], ['  spaced   out  '], ['- item'], ['12345678'], ['a'], ['true']])(
    'hides %j however it has to be quoted',
    async (password) => {
      await page.setContent(`
      <input id="plain" type="password" aria-label="Plain">
      <input id="hint" type="password" aria-label="It's: with a hint" placeholder="At least 8">
      <button aria-labelledby="plain hint">Go</button>`);
      await page.locator('#plain').fill(password);
      await page.locator('#hint').fill(password);
      const outline = await human.outline();
      // One line per field ends in its value, in quotes when YAML needs them.
      const filled = outline.split('\n').filter((line) => /: "?•{8}"?$/.test(line));
      expect(filled).toHaveLength(2);
      for (const word of password.split(/\W+/).filter((part) => part.length > 1)) {
        expect(outline).not.toContain(word);
      }
    },
  );

  it('finds fields in shadow roots, and ones a toggle has turned into text', async () => {
    await page.setContent(`
      <x-login></x-login>
      <input autocomplete="current-password" aria-label="Revealed" value="shown-to-the-user">
      <script>
        customElements.define('x-login', class extends HTMLElement {
          connectedCallback() {
            this.attachShadow({ mode: 'open' }).innerHTML =
              '<input type="password" aria-label="Shadow" value="in-the-shadows">';
          }
        });
      </script>`);
    const outline = await human.outline();
    expect(outline).toContain(`textbox "Shadow": ${HIDDEN}`);
    expect(outline).toContain(`textbox "Revealed": ${HIDDEN}`);
  });

  it('counts what the page declares as a code or a card', async () => {
    await page.setContent(`
      <label>Code <input type="number" autocomplete="one-time-code" value="493"></label>
      <label>Card <input autocomplete="billing cc-number" value="4000 1234 5678 9010"></label>
      <label>CVC <input type="tel" autocomplete="cc-csc" value="812"></label>
      <label>Key <textarea autocomplete="new-password">first line</textarea></label>
      <label>Name on card <input autocomplete="cc-name" value="Ada"></label>`);
    const outline = await human.outline();
    for (const field of ['spinbutton "Code"', 'textbox "Card"', 'textbox "CVC"', 'textbox "Key"']) {
      // In quotes where the value was a number, and twice where Playwright
      // 1.49 gives the content of a text area besides its value.
      expect(outline).toMatch(new RegExp(`${field}: "?${HIDDEN}( ${HIDDEN})?"?$`, 'm'));
    }
    expect(outline).not.toMatch(/493|9010|812|first line/);
    expect(outline).toContain('textbox "Name on card": Ada');
  });

  it('leaves the page as it was', async () => {
    await page.setContent('<input type="password" value="untouched">');
    await human.outline();
    expect(await page.locator('input').inputValue()).toBe('untouched');
  });
});
