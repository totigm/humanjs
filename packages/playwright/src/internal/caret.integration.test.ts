import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { enterField } from './caret';

/**
 * Real-browser tests for the caret giving way to the page. Where it goes
 * otherwise is covered through `human.type`, in `../keyboard`.
 *
 * Pages that place the caret or select the content when a field is entered do
 * it from a timer, because the browser places its own after the focus event.
 * So these wait until the page says its timer has run before typing, and do
 * not depend on how fast the machine is.
 */

/** A field that runs `then` on it a moment after it gets the focus. */
const field = (attributes: string, then: string) =>
  `<!doctype html><input id="field" ${attributes} onfocus="setTimeout(() => {
     ${then};
     window.hasRun = true;
   })">`;

const enter = async (page: Page, target = '#field') => {
  await page.locator(target).evaluate(enterField, 'press' as const);
  await page.locator(target).click();
};

describe('enterField (integration)', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage();
  });
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    await page.goto('about:blank');
  });

  const typeAfterThePage = async (text: string) => {
    await page.waitForFunction('window.hasRun');
    await page.keyboard.type(text);
    return page.inputValue('#field');
  };

  it('leaves the caret where an input mask puts it', async () => {
    await page.setContent(field('value="(___) ___"', 'this.setSelectionRange(1, 1)'));
    await enter(page);
    expect(await typeAfterThePage('5')).toBe('(5___) ___');
  });

  it('leaves the content the page selects selected', async () => {
    await page.setContent(field('type="number" value="1"', 'this.select()'));
    await enter(page);
    expect(await typeAfterThePage('5')).toBe('5');
  });

  it('is at the end when the page does nothing', async () => {
    await page.setContent(field('type="email" value="a-long-address@example.com"', ''));
    await enter(page);
    expect(await typeAfterThePage('!')).toBe('a-long-address@example.com!');
  });
});
