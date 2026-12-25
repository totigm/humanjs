import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { watchInput } from './input-watch';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

/** What a recording does with the answers is `recording/password-masking.integration.test.ts`. */
describe('watchInput (integration)', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    await browser?.close();
  });

  async function onPage(html: string, run: (page: Page) => Promise<void>): Promise<void> {
    const page = await browser.newPage();
    try {
      await page.setContent(html);
      await run(page);
    } finally {
      await page.close();
    }
  }

  it('waits for a field that is late', () =>
    onPage('<body></body>', async (page) => {
      await page.evaluate(() => {
        setTimeout(() => document.body.append(document.createElement('input')), 300);
      });
      expect(await (await watchInput(page.locator('input')))()).toBe('plain');
    }));

  it('takes a field that never comes for a secret', () =>
    onPage('<body></body>', async (page) => {
      expect(await (await watchInput(page.locator('input')))()).toBe('secret');
    }));

  it('does not wait for a page that is stuck', () =>
    onPage('<input>', async (page) => {
      const field = page.locator('input');
      const endWatch = await watchInput(field);
      const isStuck = page.evaluate(() => {
        setTimeout(() => {
          const until = Date.now() + 6000;
          while (Date.now() < until);
        });
      });
      await isStuck;
      await new Promise((resolve) => setTimeout(resolve, 50));
      const askedAt = Date.now();
      // It was an ordinary field, and nothing more is known.
      expect(await endWatch()).toBe('lost');
      expect(await (await watchInput(field))()).toBe('secret');
      expect(Date.now() - askedAt).toBeLessThan(5000);
    }));
});
