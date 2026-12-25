/**
 * What to say when the page a command was given does not open.
 *
 * A typo in the address or a dev server that is not running is the most common
 * way for a command to fail, and Playwright reports both with a call log and a
 * stack trace of this program. The reader needs one line.
 */

/** A page that did not open, or that somebody closed. The message is all there is to say about it. */
export class PageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PageError';
  }
}

/** Chromium's codes that have something more useful to say than their name. */
const REASONS: Readonly<Record<string, string>> = {
  ERR_CONNECTION_REFUSED: 'nothing is listening there. Is the server running?',
  ERR_INTERNET_DISCONNECTED: 'this machine is offline.',
  ERR_NAME_NOT_RESOLVED: 'there is no such address, or this machine is offline.',
  ERR_SSL_PROTOCOL_ERROR: 'it does not answer in https. A local server usually needs http://.',
};

/**
 * Explains a failed `page.goto(url)` in a line, or returns null for any other
 * error.
 */
export function explainPageError(error: unknown, url: string): PageError | null {
  if (!(error instanceof Error)) return null;
  const reason = /^page\.goto: (.+)/.exec(error.message)?.[1];
  if (reason === undefined) return null;

  const code = /net::(ERR_\w+)/.exec(reason)?.[1];
  if (code !== undefined) {
    const known = REASONS[code];
    return new PageError(
      known ? `Could not open ${url}: ${known} (${code})` : `Could not open ${url} (${code}).`,
    );
  }
  const waited = /^Timeout (\d+)ms exceeded/.exec(reason)?.[1];
  if (waited !== undefined) {
    return new PageError(
      `${url} did not finish loading in ${Number(waited) / 1000}s. --timeout <ms> gives it longer.`,
    );
  }
  return new PageError(`Could not open ${url}: ${reason}`);
}
