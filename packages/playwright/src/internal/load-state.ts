/// <reference lib="dom" />

import type { Frame, Page } from 'playwright';

/**
 * Playwright's waits for a page to load, for a browser that does not always
 * load it.
 *
 * The browser people use keeps the pages they leave in memory. Going back to
 * one shows it as it was: it does not load again, and Playwright, whose own
 * browsers have this switched off, waits for a load until its timeout. So next
 * to each of its waits the document is asked too, and the first answer counts. A
 * document that is complete has already fired its events. Everything else, such
 * as errors and timeouts, stays as Playwright has it.
 */

type LoadState = Parameters<Page['waitForLoadState']>[0];
type HistoryOptions = Parameters<Page['goBack']>[0];
type URLOptions = Parameters<Page['waitForURL']>[1];

/** A complete document says that it loaded, and nothing about the network. */
const isAboutLoading = (state: LoadState | 'commit' = 'load'): boolean =>
  state === 'load' || state === 'domcontentloaded';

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

export async function waitForLoadState(
  page: Page,
  state: LoadState,
  options: Parameters<Page['waitForLoadState']>[1],
): Promise<void> {
  const loaded = page.waitForLoadState(state, options);
  await (isAboutLoading(state) ? Promise.race([loaded, untilComplete(page)]) : loaded);
}

export async function waitForURL(
  page: Page,
  url: Parameters<Page['waitForURL']>[0],
  options: URLOptions,
): Promise<void> {
  const loaded = page.waitForURL(url, options);
  if (!isAboutLoading(options?.waitUntil)) return loaded;
  const shown = page.waitForURL(url, { ...options, waitUntil: 'commit' });
  await Promise.race([loaded, shown.then(() => untilComplete(page))]);
}

/** `page.goBack()` or `page.goForward()`. */
export async function goThroughHistory(
  page: Page,
  direction: 'goBack' | 'goForward',
  options: HistoryOptions,
): Promise<void> {
  let onNavigated = (_frame: Frame): void => {};
  // With nowhere to go nothing navigates, and Playwright returns by itself.
  const shown = new Promise<void>((resolve) => {
    onNavigated = (frame) => {
      if (frame === page.mainFrame()) resolve();
    };
  });
  page.on('framenavigated', onNavigated);
  try {
    const loaded = page[direction](options);
    await (isAboutLoading(options?.waitUntil)
      ? Promise.race([loaded, shown.then(() => untilComplete(page))])
      : loaded);
  } finally {
    page.off('framenavigated', onNavigated);
  }
}
