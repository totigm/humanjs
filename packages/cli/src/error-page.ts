/**
 * Knowing that the page that opened is the site's error page.
 *
 * To a browser a 500 is a page like any other: it loads, it can be read and
 * scrolled, and a command that only does that ends well. Whoever ran it was
 * asking about another page.
 */

import type { Page } from 'playwright';

/** What a command says about it. */
export function errorPageLine(status: number): string {
  return `The site answered ${status}, so this is its error page.`;
}

export interface SiteAnswers {
  /** The status of the last navigation, when it was an error. */
  errorStatus(): number | undefined;
  /** Forgets it. A page that comes back from the browser's memory has none. */
  forget(): void;
}

/** Follows what the site answers when `page` navigates. */
export function watchAnswers(page: Page): SiteAnswers {
  let status: number | undefined;
  page.on('response', (response) => {
    if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) {
      status = response.status();
    }
  });
  return {
    errorStatus: () => (status !== undefined && status >= 400 ? status : undefined),
    forget: () => {
      status = undefined;
    },
  };
}
