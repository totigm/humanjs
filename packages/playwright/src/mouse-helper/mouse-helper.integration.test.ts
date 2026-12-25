import { type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHuman } from '../index';
import { installMouseHelper } from './index';

/**
 * Real-browser integration tests for the cursor overlay. Specifically guards
 * against the regression where `page.setContent()` would wipe the cursor —
 * Playwright doesn't treat setContent as a navigation, so `addInitScript`
 * never re-fires. The helper now also re-injects on `domcontentloaded` AND
 * uses a DOM-element guard (not a window flag) so the re-inject actually
 * adds the cursor element back to the new document.
 *
 * Slow (~3-5s per test, mostly chromium launch); kept in a separate file
 * from the unit tests so the fast mocked tests aren't tied to a browser.
 */

const CURSOR_SELECTOR = '[data-humanjs-cursor]';

describe('installMouseHelper (integration)', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    await browser?.close();
  });

  it('installs the cursor on the initial page', async () => {
    const context = await browser.newContext();
    try {
      await installMouseHelper(context);
      const page = await context.newPage();

      const exists = await page.evaluate(
        (sel) => document.querySelector(sel) !== null,
        CURSOR_SELECTOR,
      );
      expect(exists).toBe(true);
    } finally {
      await context.close();
    }
  });

  it('survives page.setContent() — the bug this fix exists for', async () => {
    // Before the fix, setContent wiped the cursor element because:
    //   1. Playwright doesn't fire addInitScript on setContent (only on
    //      navigations like goto), and
    //   2. The in-page idempotency guard was on `window`, which persists
    //      across setContent — so even when the script DID get re-evaluated
    //      via our new domcontentloaded listener, the guard short-circuited.
    // After the fix, the guard checks for the cursor DOM element instead.
    const context = await browser.newContext();
    try {
      await installMouseHelper(context);
      const page = await context.newPage();

      // First setContent — cursor should re-inject via domcontentloaded
      await page.setContent('<html><body style="background:#222">first</body></html>');
      // Brief wait so the async re-inject from the domcontentloaded handler
      // settles before we query.
      await page.waitForTimeout(50);
      expect(
        await page.evaluate((sel) => document.querySelector(sel) !== null, CURSOR_SELECTOR),
      ).toBe(true);

      // Second setContent — same path again, exercises the DOM-element
      // guard explicitly (window guard would have falsely returned "installed")
      await page.setContent('<html><body style="background:#444">second</body></html>');
      await page.waitForTimeout(50);
      expect(
        await page.evaluate((sel) => document.querySelector(sel) !== null, CURSOR_SELECTOR),
      ).toBe(true);
    } finally {
      await context.close();
    }
  });

  it('survives page.goto() — the addInitScript path', async () => {
    const context = await browser.newContext();
    try {
      await installMouseHelper(context);
      const page = await context.newPage();

      await page.goto('data:text/html,<html><body>goto</body></html>');
      expect(
        await page.evaluate((sel) => document.querySelector(sel) !== null, CURSOR_SELECTOR),
      ).toBe(true);
    } finally {
      await context.close();
    }
  });

  it('installs on pages created AFTER installMouseHelper(context) returned', async () => {
    const context = await browser.newContext();
    try {
      await installMouseHelper(context);

      // Page created after the install — covered by the context-level
      // `context.on('page', ...)` listener that attaches per-page hooks.
      const page = await context.newPage();
      await page.setContent('<html><body>later</body></html>');
      await page.waitForTimeout(50);
      expect(
        await page.evaluate((sel) => document.querySelector(sel) !== null, CURSOR_SELECTOR),
      ).toBe(true);
    } finally {
      await context.close();
    }
  });

  describe('one cursor per page', () => {
    const HTML = '<!doctype html><body style="margin:0"><button id="go">Go</button></body>';

    /** A context whose every request gets `HTML`, so `goto` is a real navigation. */
    const openContext = async (): Promise<BrowserContext> => {
      const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
      await context.route('**/*', (route) =>
        route.fulfill({ contentType: 'text/html', body: HTML }),
      );
      return context;
    };
    const cursors = (page: Page) => page.locator(CURSOR_SELECTOR).count();
    /** Ripples are the only elements that run this animation. */
    const ripplesOfAClick = async (page: Page) => {
      await page.mouse.click(20, 10);
      return page.evaluate(
        () =>
          document.getAnimations().filter((animation) => animation.id === 'humanjs-ripple').length,
      );
    };

    for (const [order, install] of [
      [
        'the context, then the page',
        async (context: BrowserContext, page: Page) => {
          await installMouseHelper(context);
          await installMouseHelper(page);
        },
      ],
      [
        'the page, then the context',
        async (context: BrowserContext, page: Page) => {
          await installMouseHelper(page);
          await installMouseHelper(context);
        },
      ],
    ] as const) {
      it(`when it is installed on ${order}`, async () => {
        const context = await openContext();
        try {
          const page = await context.newPage();
          await install(context, page);
          await page.goto('http://one.test/');
          expect(await cursors(page)).toBe(1);
          expect(await ripplesOfAClick(page)).toBe(1);

          await page.goto('http://two.test/');
          expect(await cursors(page)).toBe(1);

          await page.setContent(HTML);
          await expect.poll(() => cursors(page)).toBe(1);
          expect(await ripplesOfAClick(page)).toBe(1);
        } finally {
          await context.close();
        }
      });
    }

    it('and a session on the page keeps the one that is there, with its style', async () => {
      const context = await openContext();
      try {
        await installMouseHelper(context, { color: '#00ff00' });
        const page = await context.newPage();
        await createHuman(page, { speed: 'instant' });
        await page.goto('http://one.test/');
        expect(await cursors(page)).toBe(1);
        expect(await page.locator(`${CURSOR_SELECTOR} path`).getAttribute('fill')).toBe('#00ff00');
      } finally {
        await context.close();
      }
    });
  });

  describe('on a page with a strict content security policy', () => {
    for (const [forbids, policy] of [
      ['inline styles', "default-src 'self'; style-src 'self'"],
      ['markup from strings', "require-trusted-types-for 'script'; trusted-types 'none'"],
    ] as const) {
      it(`draws the same cursor and ripple when it forbids ${forbids}`, async () => {
        const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
        try {
          await context.route('**/*', (route) =>
            route.fulfill({
              contentType: 'text/html',
              headers: { 'content-security-policy': policy },
              body: '<!doctype html><body><p>Strict</p></body>',
            }),
          );
          await installMouseHelper(context);
          const page = await context.newPage();
          const complaints: string[] = [];
          page.on('pageerror', (error) => complaints.push(error.message));
          page.on('console', (message) => {
            if (message.type() === 'error') complaints.push(message.text());
          });
          await page.goto('http://strict.test/');

          const arrow = page.locator(`${CURSOR_SELECTOR} svg`);
          expect(await arrow.locator('path').count()).toBe(1);
          // The halo reaches past the box of the drawing.
          expect(await arrow.evaluate((svg) => getComputedStyle(svg).overflow)).toBe('visible');

          await page.mouse.move(200, 150);
          await page.mouse.down();
          const ripple = await page.evaluate(() => {
            const animation = document
              .getAnimations()
              .find((candidate) => candidate.id === 'humanjs-ripple');
            const target = (animation?.effect as KeyframeEffect | null)?.target;
            if (!target) return null;
            const box = target.getBoundingClientRect();
            return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
          });
          await page.mouse.up();
          expect(ripple?.x).toBeCloseTo(200, 0);
          expect(ripple?.y).toBeCloseTo(150, 0);
          expect(complaints).toEqual([]);
        } finally {
          await context.close();
        }
      });
    }
  });

  describe('over what the browser draws above the page', () => {
    /** Each opens with a click on `#open`, and is there at 300, 200. */
    const LAYERS: Record<string, string> = {
      'a modal dialog': `
        <dialog></dialog>
        <script>document.querySelector('#open').onclick = () => document.querySelector('dialog').showModal();</script>`,
      'a popover': `
        <div popover></div>
        <script>document.querySelector('#open').onclick = () => document.querySelector('[popover]').showPopover();</script>`,
      'a dialog in a web component': `
        <x-dialog></x-dialog>
        <script>
          const root = document.querySelector('x-dialog').attachShadow({ mode: 'open' });
          root.innerHTML = '<style>dialog { box-sizing: border-box; width: 400px; height: 300px }</style><dialog></dialog>';
          document.querySelector('#open').onclick = () => root.querySelector('dialog').showModal();
        </script>`,
      'an element in full screen': `
        <section></section>
        <script>document.querySelector('#open').onclick = () => document.querySelector('section').requestFullscreen();</script>`,
    };

    const open = async (layer: string, css = ''): Promise<Page> => {
      const context = await browser.newContext({ viewport: { width: 640, height: 480 } });
      await installMouseHelper(context);
      const page = await context.newPage();
      await page.setContent(`
        <style>
          button { position: fixed; left: 0; top: 0; width: 60px; height: 40px }
          dialog, [popover]:not([data-humanjs-overlay]) { box-sizing: border-box; width: 400px; height: 300px }
          section { background: white }
          ${css}
        </style>
        <button id="open">Open</button>${LAYERS[layer]}`);
      await expect.poll(() => page.locator(CURSOR_SELECTOR).count()).toBe(1);
      return page;
    };

    /** Whether anybody sees it: the page looks different without it. */
    const isSeen = async (page: Page, selector: string): Promise<boolean> => {
      const hide = (value: string) =>
        page.locator(selector).evaluateAll((nodes, visibility) => {
          for (const node of nodes) (node as HTMLElement).style.visibility = visibility;
        }, value);
      // On its way it is still outside the layer, and so is the ripple of the click.
      await page.evaluate(() =>
        Promise.allSettled(document.getAnimations().map((a) => a.finished)),
      );
      await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
      const shown = await page.screenshot();
      await hide('hidden');
      const hidden = await page.screenshot();
      await hide('visible');
      return !shown.equals(hidden);
    };

    for (const layer of Object.keys(LAYERS)) {
      it(`shows the cursor over ${layer}`, async () => {
        const page = await open(layer);
        try {
          await page.mouse.move(30, 20);
          await page.mouse.down();
          await page.mouse.up();
          await page.mouse.move(300, 200);
          await expect.poll(() => isSeen(page, CURSOR_SELECTOR)).toBe(true);
        } finally {
          await page.context().close();
        }
      });
    }

    it('is not a popover for the page to find, unless one of its own is open', async () => {
      const page = await open('a popover');
      const popovers = () => page.evaluate(() => document.querySelectorAll('[popover]').length);
      try {
        await page.mouse.move(100, 100);
        expect(await popovers()).toBe(1);
        await page.evaluate(() => document.querySelector<HTMLElement>('[popover]')?.showPopover());
        await expect.poll(popovers).toBe(2);
        await page.evaluate(() => document.querySelector<HTMLElement>('[popover]')?.hidePopover());
        await expect.poll(popovers).toBe(1);
      } finally {
        await page.context().close();
      }
    });

    it('shows a cursor that was resting where a dialog opened', async () => {
      const page = await open('a modal dialog', 'dialog { margin: 0; width: 100%; height: 100% }');
      try {
        await page.mouse.move(30, 20);
        await page.mouse.down();
        await page.mouse.up();
        await expect.poll(() => isSeen(page, CURSOR_SELECTOR)).toBe(true);
      } finally {
        await page.context().close();
      }
    });
  });

  describe('pages with frames', () => {
    /** Which documents are showing a cursor: the page itself, its iframe, or both. */
    const showing = async (page: Page): Promise<string[]> => {
      const names: string[] = [];
      for (const frame of page.frames()) {
        const shown = await frame.evaluate(
          (sel) =>
            Array.from(document.querySelectorAll<HTMLElement>(sel)).filter(
              (cursor) => cursor.style.opacity !== '0',
            ).length,
          CURSOR_SELECTOR,
        );
        for (let i = 0; i < shown; i++) names.push(frame === page.mainFrame() ? 'page' : 'iframe');
      }
      return names;
    };

    for (const [origin, src] of [
      ['same', 'http://site.test/frame'],
      ['another', 'http://widget.test/frame'],
    ] as const) {
      it(`shows the cursor in the document it is over (iframe from ${origin} origin)`, async () => {
        const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
        try {
          await context.route('**/*', (route) =>
            route.fulfill({
              contentType: 'text/html',
              body: route.request().url().endsWith('/frame')
                ? '<!doctype html><body style="margin:0;height:200px">embedded</body>'
                : `<!doctype html><body style="margin:0"><iframe src="${src}"
                    style="position:absolute;left:200px;top:200px;width:300px;height:200px;border:0"></iframe></body>`,
            }),
          );
          await installMouseHelper(context);
          const page = await context.newPage();
          await page.goto('http://site.test/');

          // Before the cursor has been anywhere near it.
          expect(await showing(page)).toEqual(['page']);

          await page.mouse.move(100, 100);
          await page.mouse.move(300, 300, { steps: 5 });
          await expect.poll(() => showing(page)).toEqual(['iframe']);

          await page.mouse.move(100, 100, { steps: 5 });
          await expect.poll(() => showing(page)).toEqual(['page']);
        } finally {
          await context.close();
        }
      });

      it(`hands the cursor over when a frame opens and closes under it (iframe from ${origin} origin)`, async () => {
        const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
        try {
          await context.route('**/*', (route) =>
            route.fulfill({
              contentType: 'text/html',
              body: '<!doctype html><body style="margin:0;height:200px">text</body>',
            }),
          );
          await installMouseHelper(context);
          const page = await context.newPage();
          await page.goto('http://site.test/');
          await page.mouse.move(300, 300, { steps: 5 });

          await page.evaluate((url) => {
            const frame = document.createElement('iframe');
            frame.src = url;
            frame.style.cssText =
              'position:absolute;left:200px;top:200px;width:300px;height:200px;border:0';
            document.body.append(frame);
          }, src);
          // Nothing moves the mouse from here on.
          await expect.poll(() => showing(page)).toEqual(['iframe']);
          const inside = page.frames()[1]?.locator(CURSOR_SELECTOR);
          expect(await inside?.evaluate((el) => el.style.transform)).toBe(
            'translate(100px, 100px)',
          );

          await page.evaluate(() => document.querySelector('iframe')?.remove());
          await expect.poll(() => showing(page)).toEqual(['page']);
        } finally {
          await context.close();
        }
      });
    }

    // Chromium tells the page with one more frame than it takes to show the
    // change, which a still page does not always draw. Hence the many times.
    for (const [how, close] of [
      ['is removed', (frame: HTMLElement) => frame.remove()],
      ['is hidden', (frame: HTMLElement) => frame.style.setProperty('display', 'none')],
    ] as const) {
      it(`gets the cursor back every time a frame ${how}`, { timeout: 60_000 }, async () => {
        const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
        try {
          await installMouseHelper(context);
          const closings = async () => {
            const page = await context.newPage();
            await page.goto('data:text/html,<body style="margin:0">text</body>');
            await page.mouse.move(300, 300, { steps: 5 });
            for (let i = 0; i < 12; i++) {
              const frame = await page.evaluateHandle(() => {
                const frame = document.createElement('iframe');
                frame.style.cssText =
                  'position:absolute;left:200px;top:200px;width:300px;height:200px;border:0';
                return document.body.appendChild(frame);
              });
              // Opening one takes the same extra frame. That is not what this is
              // about, so here the test asks for it.
              const opened = async () => {
                await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
                return showing(page);
              };
              await expect.poll(opened, { timeout: 5000 }).not.toContain('page');
              await frame.evaluate(close);
              await expect.poll(() => showing(page), { timeout: 5000 }).toContain('page');
            }
          };
          await Promise.all(Array.from({ length: 4 }, closings));
        } finally {
          await context.close();
        }
      });
    }
  });
});
