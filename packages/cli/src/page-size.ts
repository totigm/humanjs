import type { Page } from 'playwright';
import type { Viewport } from './args';

/** The two of the page's own globals that are used here: this compiles without the DOM library. */
interface Window {
  readonly innerWidth: number;
  readonly innerHeight: number;
}

/**
 * The size of what is on screen.
 *
 * Playwright knows the one it gave the page. In a window of the person's
 * browser it gave none, and the page has whatever size the window has.
 */
export async function pageSize(page: Page): Promise<Viewport> {
  const given = page.viewportSize();
  if (given) return given;
  const ask = () =>
    page.evaluate(() => {
      const { innerWidth, innerHeight } = globalThis as unknown as Window;
      return { width: innerWidth, height: innerHeight };
    });
  // A page that goes to another meanwhile does not answer. The next one has the same window.
  return ask().catch(ask);
}
