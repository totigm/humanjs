import { type Browser, chromium, type Locator, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHuman } from '../index';
import { generatePlaywrightTest } from './codegen';
import { parseTimeline } from './parse';
import { replayTimeline } from './replay';

/**
 * A Locator is how Playwright tells people to find things, and a timeline can
 * only hold a string. The string comes from a private field of Playwright's, so
 * this suite runs on every version in the compatibility matrix: if the field
 * goes away, these tests say so before a user's recording does.
 */

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const PAGE = `<!doctype html><body>
  <button data-testid="save">Save "all" it's</button>
  <label>Full name <input placeholder="Ada" title="who"></label>
  <ul>
    <li>Tea <button>Add</button></li>
    <li>Coffee <button>Add</button></li>
  </ul>
  <img alt="Logo" src="data:," width="20" height="20">
  <iframe srcdoc="<button onclick='parent.clicked(this)'>Inside</button>"></iframe>
  <script>
    window.clicked = (element) => { document.title = element.outerHTML + element.parentElement.textContent; };
    document.addEventListener('click', (event) => clicked(event.target));
  </script>
</body>`;

const LOCATORS: Readonly<Record<string, (page: Page) => Locator>> = {
  'locator().first()': (page) => page.locator('button').first(),
  'locator() with XPath': (page) => page.locator('//ul/li[2]/button'),
  getByRole: (page) => page.getByRole('button', { name: 'Save "all" it\'s' }),
  'getByRole with a RegExp': (page) => page.getByRole('button', { name: /^save/i }),
  getByText: (page) => page.getByText('Save "all"'),
  getByLabel: (page) => page.getByLabel('Full name'),
  getByPlaceholder: (page) => page.getByPlaceholder('Ada'),
  getByTitle: (page) => page.getByTitle('who', { exact: true }),
  getByAltText: (page) => page.getByAltText('Logo'),
  getByTestId: (page) => page.getByTestId('save'),
  'filter by text': (page) =>
    page.getByRole('listitem').filter({ hasText: 'Coffee' }).getByRole('button'),
  'filter by Locator': (page) =>
    page
      .getByRole('listitem')
      .filter({ has: page.getByText('Tea') })
      .getByRole('button'),
  'and()': (page) => page.getByRole('button').and(page.getByTestId('save')),
  'nth()': (page) => page.getByRole('button', { name: 'Add' }).nth(-1),
  frameLocator: (page) => page.frameLocator('iframe').getByRole('button'),
};

describe('Locators in a timeline (integration)', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    await browser?.close();
  });

  async function freshPage(): Promise<Page> {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.setContent(PAGE);
    await page.frameLocator('iframe').getByRole('button').waitFor();
    return page;
  }

  /** Records one click on `locator`, and returns the timeline as a file would hold it. */
  async function recordClick(page: Page, locator: Locator) {
    const human = await createHuman(page, { speed: 'instant', cursor: false });
    const recording = await human.record({ video: false }, () => human.click(locator));
    return parseTimeline(JSON.parse(JSON.stringify(recording.timeline)));
  }

  for (const [name, build] of Object.entries(LOCATORS)) {
    it(`replays and exports ${name}`, async () => {
      const page = await freshPage();
      const timeline = await recordClick(page, build(page));
      const clicked = await page.title();
      expect(clicked).not.toBe('');
      expect(timeline.events[0]?.params.unresolved).toBeUndefined();

      const again = await freshPage();
      expect((await replayTimeline(again, timeline, { cursor: false })).status).toBe('pass');
      expect(await again.title()).toBe(clicked);

      const spec = generatePlaywrightTest(timeline);
      expect(spec).toContain('await human.click(');
      // The printed form is an expression, and must not end up in a string.
      expect(spec).not.toMatch(/human\.click\('(getBy|locator\()/);
    });
  }

  it('flags a Locator that starts inside a Frame, which a selector cannot say', async () => {
    const page = await freshPage();
    const frame = page.frames().find((candidate) => candidate !== page.mainFrame());
    if (!frame) throw new Error('the fixture has an iframe');
    const timeline = await recordClick(page, frame.getByRole('button'));
    expect(timeline.events[0]?.params).toEqual({
      target: "getByRole('button')",
      unresolved: ['target'],
    });

    const again = await freshPage();
    const result = await replayTimeline(again, timeline, { cursor: false });
    expect(result.status).toBe('fail');
    expect(await again.title()).toBe('');
    expect(generatePlaywrightTest(timeline)).toContain('// left out: click — no selector');
  });
});
