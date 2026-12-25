import { describe, expect, it } from 'vitest';
import { explainPageError } from './page-error';

/** What Playwright throws, call log and all. */
const failed = (reason: string): Error =>
  new Error(
    `page.goto: ${reason}\nCall log:\n[2m  - navigating to "https://example.test/", waiting until "load"[22m\n`,
  );

const explain = (reason: string): string | undefined =>
  explainPageError(failed(reason), 'https://example.test')?.message;

describe('explainPageError', () => {
  it.each([
    ['net::ERR_NAME_NOT_RESOLVED at https://example.test/', /no such address.*offline/],
    ['net::ERR_CONNECTION_REFUSED at https://example.test/', /Is the server running\?/],
    ['net::ERR_SSL_PROTOCOL_ERROR at https://example.test/', /http:\/\//],
    ['net::ERR_CERT_DATE_INVALID at https://example.test/', /ERR_CERT_DATE_INVALID/],
    ['Timeout 1500ms exceeded.', /1\.5s\. --timeout/],
    ['Download is starting', /Could not open https:\/\/example\.test: Download is starting/],
  ])('turns "%s" into one line that names the page', (reason, expected) => {
    const message = explain(reason);
    expect(message).toMatch(expected);
    expect(message).toContain('https://example.test');
    expect(message).not.toContain('\n');
  });

  it('leaves every other failure alone', () => {
    expect(explainPageError(new Error('locator.hover: Timeout 100ms exceeded.'), 'x')).toBeNull();
    expect(explainPageError(new TypeError('x is not a function'), 'x')).toBeNull();
    expect(explainPageError('page.goto: thrown as text', 'x')).toBeNull();
  });
});
