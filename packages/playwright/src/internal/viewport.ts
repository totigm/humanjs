/// <reference lib="dom" />

import type { Page } from 'playwright';

export interface Size {
  readonly width: number;
  readonly height: number;
}

/** How many documents in a row may go away before they answer. */
const MAX_NAVIGATIONS = 5;

/**
 * The size of what is on screen, in the pixels everything else is measured in.
 *
 * Playwright knows it only when the page was given one. A page as big as its
 * window (`viewport: null`, or a browser that was attached to) is asked. So is
 * a phone page: without a viewport meta tag it is laid out wider than the phone
 * and zoomed out to fit, and that is not the size its context was created with.
 */
export async function readViewport(ctx: {
  readonly page: Page;
  readonly touch?: unknown;
}): Promise<Size> {
  const given = ctx.touch ? null : ctx.page.viewportSize();
  if (given) return given;
  for (let navigations = 1; ; navigations++) {
    try {
      return await ctx.page.evaluate(() => ({
        width: window.innerWidth,
        height: window.innerHeight,
      }));
    } catch (error) {
      // The document went away while it was being asked. The next one has the
      // same window, and Playwright waits for it.
      const isNavigation = /because of a navigation/.test(String(error));
      if (!isNavigation || navigations === MAX_NAVIGATIONS) throw error;
    }
  }
}
