import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHuman, type Human } from '../index';

/**
 * Real-browser tests for `human.selectText({ text })`: finding a piece of text
 * in an element and selecting exactly that, across markup and whitespace that
 * the reader does not see.
 */

const PAGE = `<!doctype html><body>
  <p id="plain">The quick brown fox jumps over the lazy dog.</p>
  <p id="marked">The quick <b>brown</b> fox <i>jumps</i> over</p>
  <p id="loose">
    The   quick
    brown <b> fox </b>	jumps
  </p>
  <p id="twice">one fish two fish red fish</p>
</body>`;

describe('selectText (integration)', () => {
  let browser: Browser;
  let page: Page;
  let human: Human;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage();
  });
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    await page.setContent(PAGE);
    human = await createHuman(page, { speed: 'instant' });
  });

  /** The selected text, and where it starts and ends in the document's own text nodes. */
  const selection = () =>
    page.evaluate(() => {
      const selected = document.getSelection();
      const range = selected?.getRangeAt(0);
      return {
        text: selected?.toString(),
        from: [range?.startContainer.textContent, range?.startOffset],
        to: [range?.endContainer.textContent, range?.endOffset],
      };
    });

  it('selects a piece of plain text', async () => {
    await human.selectText('#plain', { text: 'brown fox' });
    const whole = 'The quick brown fox jumps over the lazy dog.';
    expect(await selection()).toEqual({ text: 'brown fox', from: [whole, 10], to: [whole, 19] });
  });

  it('selects up to the first and last character', async () => {
    await human.selectText('#plain', { text: 'The' });
    expect((await selection()).text).toBe('The');
    await human.selectText('#plain', { text: 'dog.' });
    expect((await selection()).text).toBe('dog.');
  });

  it('selects across markup', async () => {
    await human.selectText('#marked', { text: 'quick brown fox j' });
    expect(await selection()).toEqual({
      text: 'quick brown fox j',
      from: ['The quick ', 4],
      to: ['jumps', 1],
    });
  });

  it('finds text whose whitespace the page collapses', async () => {
    await human.selectText('#loose', { text: 'quick brown fox jumps' });
    expect((await selection()).text).toBe('quick brown fox jumps');
    // And the other way around: the whitespace asked for does not matter.
    await human.selectText('#plain', { text: '  quick\n  brown ' });
    expect((await selection()).text).toBe('quick brown');
  });

  it('takes the first of several matches', async () => {
    await human.selectText('#twice', { text: 'fish' });
    expect((await selection()).from).toEqual(['one fish two fish red fish', 4]);
  });

  it('selects the whole element when the text is not in it', async () => {
    await human.selectText('#twice', { text: 'blue fish' });
    expect((await selection()).text).toBe('one fish two fish red fish');
  });
});
