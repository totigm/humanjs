import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { inferSelectors } from './selectors';

/**
 * Selectors are asked of the engine that will use them: each case has to find,
 * with Playwright, the one element it was inferred for.
 */

declare global {
  interface Window {
    selectors: { inferSelectors: typeof inferSelectors };
  }
}

interface Case {
  readonly name: string;
  readonly html: string;
  /** Finds the element to infer for, with plain DOM calls. Defaults to `.it`. */
  readonly find?: string;
  /** The candidate expected first. */
  readonly first?: string;
}

const cases: Case[] = [
  {
    name: 'a button',
    html: '<button class="it">Save</button>',
    first: 'role=button[name="Save"]',
  },
  {
    name: 'quotes in a name',
    html: '<button class="it">Say "hi" \\ bye</button>',
    first: 'role=button[name="Say \\"hi\\" \\\\ bye"]',
  },
  {
    name: 'a card whose name comes from two blocks',
    html: '<a class="it" href="#"><h3>Title</h3><p>Desc</p></a>',
    first: 'role=link[name="Title Desc"]',
  },
  {
    name: 'inline elements inside a name, without a space of their own',
    html: '<button class="it">Sa<b>ve</b> <i>all</i><br>now</button>',
    first: 'role=button[name="Save all now"]',
  },
  {
    name: 'an icon, hidden text and text from CSS in a name',
    html: `<style>.star::before{content:"\\2605 "}.badge::after{content:"new";display:block}</style>
      <button class="it star badge"><svg width="9" height="9"><title>Heart</title></svg>
      <img alt="Like" src="data:,"><span hidden>no</span><span aria-hidden="true">no</span></button>`,
  },
  {
    name: 'a field named by its label, with a control inside it',
    html: `<label for="n">Copies <select><option>one</option><option selected>two</option></select></label>
      <input id="n" class="it">`,
    first: 'role=textbox[name="Copies two"]',
  },
  {
    name: 'a field named by two labels',
    html: '<label for="n">First</label><label for="n">Second</label><input id="n" class="it">',
    first: 'role=textbox[name="First Second"]',
  },
  {
    name: 'a field named by its placeholder',
    html: '<input class="it" type="email" placeholder="you@example.com">',
    first: 'role=textbox[name="you@example.com"]',
  },
  {
    name: 'a field named by other elements, one of them hidden',
    html: `<span id="a">Billing</span><span id="b" hidden>zip code</span>
      <input class="it" aria-labelledby="a b">`,
    first: 'role=textbox[name="Billing zip code"]',
  },
  {
    name: 'a submit button without a value',
    html: '<form><input class="it" type="submit"></form>',
  },
  { name: 'an image button', html: '<input class="it" type="image" alt="Search" src="data:,">' },
  {
    name: 'a field with suggestions',
    html: '<datalist id="d"></datalist><input class="it" list="d" title="City">',
    first: 'role=combobox[name="City"]',
  },
  {
    name: 'the second of two buttons with the same name',
    html: '<ul><li>a <button>Delete</button></li><li>b <button class="it">Delete</button></li></ul>',
    first: 'li:nth-of-type(2) > button',
  },
  {
    name: 'a button whose twin is hidden',
    html: '<button hidden>Delete</button><button class="it">Delete</button>',
    first: 'role=button[name="Delete"]',
  },
  {
    name: 'a repeated name with a test id to tell them apart',
    html: '<button data-testid="x">Go</button><button class="it" data-testid="y">Go</button>',
    first: '[data-testid="y"]',
  },
  {
    name: 'a test id used twice',
    html: '<div data-testid="row"></div><div class="it" data-testid="row"></div>',
    first: 'div:nth-of-type(2)',
  },
  {
    name: 'plain text',
    html: '<div role="list"><div>One</div><div class="it">Two</div></div>',
    first: 'text="Two"',
  },
  {
    name: 'a dialog, which is not named by everything in it',
    html: '<div class="it" role="dialog"><p>Sure?</p><button>Yes</button></div>',
  },
  {
    name: 'a field that says it is presentational, and has a name',
    html: '<input class="it" role="none" aria-label="q">',
    first: 'role=textbox[name="q"]',
  },
  {
    name: 'an image that says it is presentational, and is described',
    html: '<img class="it" role="presentation" alt="Map" src="data:," aria-describedby="x">',
    first: 'role=img[name="Map"]',
  },
  {
    name: 'an element that is presentational',
    html: '<div class="it" role="none" title="Row">One</div>',
    first: 'text="One"',
  },
  {
    name: 'a button that is presentational but disabled',
    html: '<button class="it" role="presentation" title="Close" disabled><i></i></button>',
  },
  {
    name: 'an id a stylesheet would have to escape',
    html: '<div class="it" id="1:a.b"></div>',
    first: '#\\31 \\:a\\.b',
  },
  { name: 'a shape in a drawing', html: '<svg><g><path/><path class="it"/></g></svg>' },
  {
    name: 'a button in a web component',
    html: '<x-card><template shadowrootmode="open"><button>Buy</button></template></x-card>',
    find: 'x-card >> button',
    first: 'role=button[name="Buy"]',
  },
  {
    name: 'a plain element in the second of two equal components',
    html: ['', '']
      .fill('<x-c><template shadowrootmode="open"><i></i><i></i></template></x-c>')
      .join(''),
    find: 'x-c:nth-of-type(2) >> i:nth-of-type(2)',
  },
  {
    name: 'a component inside a component',
    html: `<x-a><template shadowrootmode="open"><x-b><template shadowrootmode="open"><p>deep</p></template></x-b>
      </template></x-a>`,
    find: 'x-a >> x-b >> p',
    first: 'text="deep"',
  },
  {
    name: 'a link named by what is slotted into it',
    html: `<x-link><template shadowrootmode="open"><a href="#">Read <slot></slot></a></template>more</x-link>`,
    find: 'x-link >> a',
    first: 'role=link[name="Read more"]',
  },
];

describe('inferSelectors', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage();
  });
  afterAll(async () => {
    await browser.close();
  });

  for (const { name, html, find = '.it', first } of cases) {
    it(`finds ${name}`, async () => {
      await page.setContent(`<!doctype html><body>${html}</body>`);
      await page.addScriptTag({ path: inject('selectorsPath') });
      const element = await page.evaluateHandle((path) => {
        let scope: ParentNode = document;
        let found: Element | null = null;
        for (const part of path.split(' >> ')) {
          found = scope.querySelector(part);
          if (!found) throw new Error(`fixture missing: ${part}`);
          scope = found.shadowRoot ?? found;
        }
        return found as Element;
      }, find);
      const candidates = await element.evaluate((el) => window.selectors.inferSelectors(el));

      if (first !== undefined) expect(candidates[0]).toBe(first);
      expect(candidates.length).toBeGreaterThan(0);

      // Unique candidates come first, and then the ones that match more.
      const counts = await Promise.all(candidates.map((one) => page.locator(one).count()));
      expect(counts[0]).toBe(1);
      expect(counts).toEqual([...counts].sort((a, b) => a - b));
      expect(counts).not.toContain(0);

      for (const [index, candidate] of candidates.entries()) {
        if (counts[index] !== 1) continue;
        const same = await page
          .locator(candidate)
          .evaluate((found, el) => found === el || el.contains(found), element);
        expect(same, candidate).toBe(true);
      }
    });
  }

  it('leaves what a sensitive field holds out of every selector', async () => {
    await page.setContent(`<!doctype html><body>
      <label><input type="checkbox"> Protect with <input type="password" value="hunter2"></label>
      <label><input type="checkbox"> Pay with <input autocomplete="cc-number" value="hunter2"></label>
      <label><input type="checkbox"> PIN <input style="-webkit-text-security:disc" value="hunter2"></label>
      <label><input type="checkbox"> Call it <input value="Home"></label>`);
    await page.addScriptTag({ path: inject('selectorsPath') });
    const candidates = await page.evaluate(() =>
      [...document.querySelectorAll('[type=checkbox], label')].map((el) =>
        window.selectors.inferSelectors(el),
      ),
    );
    expect(JSON.stringify(candidates)).not.toContain('hunter2');
    // A field like any other is part of the name, for Playwright too.
    expect(candidates.flat()).toContain('role=checkbox[name="Call it Home"]');
    expect(await page.locator('role=checkbox[name="Call it Home"]').count()).toBe(1);
  });
});
