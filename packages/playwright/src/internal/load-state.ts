/// <reference lib="dom" />

import type { Page } from 'playwright';

type LoadState = NonNullable<Parameters<Page['waitForLoadState']>[0]>;

interface WaitOptions {
  readonly waitUntil?: LoadState | 'commit';
  readonly timeout?: number;
}

/**
 * Waits until the page has loaded, also when nobody announces it.
 *
 * The browser people use keeps the pages they leave in memory. Going back to
 * one shows it as it was: it does not load again, and Playwright, whose own
 * browsers have this switched off, waits for a load until its timeout. So the
 * document is asked as well. One that is complete has already fired its events.
 */
export async function untilLoaded(
  page: Page,
  state: LoadState = 'load',
  options: { readonly timeout?: number } = {},
): Promise<void> {
  const announced = page.waitForLoadState(state, options);
  // A complete document says nothing about the network.
  if (state === 'networkidle') return announced;
  await Promise.race([announced, untilComplete(page)]);
}

/** Never rejects: when the page cannot be asked, Playwright's own wait decides. */
async function untilComplete(page: Page): Promise<void> {
  try {
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          if (document.readyState === 'complete') resolve();
          else addEventListener('load', () => resolve(), { once: true });
        }),
    );
  } catch {
    await new Promise<never>(() => {});
  }
}

/**
 * Does something that ends in a navigation, `navigate`, and waits until the
 * page it leads to has loaded, as far as `waitUntil` asks.
 */
export async function thenLoaded(
  page: Page,
  { waitUntil = 'load', ...rest }: WaitOptions = {},
  navigate: (options: { waitUntil: 'commit'; timeout?: number }) => Promise<unknown>,
): Promise<void> {
  await navigate({ ...rest, waitUntil: 'commit' });
  if (waitUntil !== 'commit') await untilLoaded(page, waitUntil, rest);
}
