import { describe, expect, it } from 'vitest';
import { hostOf, hostsIn, redactInputs, redactUrl, redactUrls, shownUrl } from './redact';

describe('redactUrl', () => {
  it.each([
    ['https://a.test/cb?code=abc&state=xyz', 'https://a.test/cb?code=***&state=xyz'],
    [
      'https://a.test/#access_token=abc&expires_in=60',
      'https://a.test/#access_token=***&expires_in=60',
    ],
    ['https://a.test/#/reset?token=abc', 'https://a.test/#/reset?token=***'],
    ['https://ada:pw@a.test/x', 'https://***@a.test/x'],
    ['https://ada:p@ss@a.test/x', 'https://***@a.test/x'],
    [
      'https://s3.test/f?X-Amz-Signature=abc&X-Amz-Credential=AK%2F1&X-Amz-Date=1',
      'https://s3.test/f?X-Amz-Signature=***&X-Amz-Credential=***&X-Amz-Date=1',
    ],
    [
      'wss://b.test/?accessToken=a&apiKey=b&apikey=c',
      'wss://b.test/?accessToken=***&apiKey=***&apikey=***',
    ],
    ['/relative?client_secret=abc', '/relative?client_secret=***'],
    [
      'https://a.test/cart;jsessionid=abc.node1/items;v=2?page=2',
      'https://a.test/cart;jsessionid=***/items;v=2?page=2',
    ],
    ['https://a.test/x?token=abc;def&page=2', 'https://a.test/x?token=***&page=2'],
  ])('masks the credentials in %s', (url, expected) => {
    expect(redactUrl(url)).toBe(expected);
  });

  it.each([
    'https://a.test/search?q=tokens&page=2',
    'https://a.test/?country_code=ar&keyword=x&monkey=1',
    'https://a.test/?token=&code',
    'https://a.test/@ada/posts?email=ada@b.test',
    'about:blank',
  ])('leaves %s alone', (url) => {
    expect(redactUrl(url)).toBe(url);
  });
});

describe('shownUrl', () => {
  it('cuts an address that would fill the answer', () => {
    expect(shownUrl('https://a.test/?token=abc')).toBe('https://a.test/?token=***');
    expect(shownUrl(`https://a.test/${'x'.repeat(9000)}`)).toHaveLength(501);
  });
});

describe('redactUrls', () => {
  it('masks inside a sentence and keeps the rest', () => {
    expect(redactUrls('GET "https://a.test/x?token=abc" failed (see https://a.test/docs)')).toBe(
      'GET "https://a.test/x?token=***" failed (see https://a.test/docs)',
    );
  });
});

describe('redactInputs', () => {
  it.each([
    ['<input id="pw" value="abc"/> is not visible', '<input id="pw" value="***"…/> is not visible'],
    // Nothing in the quote is escaped, and a long one is cut.
    ['<input value="a" b="c"/>d" class="e"/>', '<input value="***"…/>'],
    ['<input id="pw" value="abcd…/>', '<input id="pw" value="***"…/>'],
    [
      '1) <input id="a" value="b"/> aka x\n2) <input id="c"/> aka y',
      '1) <input id="a" value="***"…/> aka x\n2) <input id="c"/> aka y',
    ],
  ])('masks the value in %j', (text, expected) => {
    expect(redactInputs(text)).toBe(expected);
  });

  it.each(['<input id="pw"/> is not visible', '<li value="3">three</li>'])(
    'leaves %j alone',
    (text) => {
      expect(redactInputs(text)).toBe(text);
    },
  );
});

describe('hostOf', () => {
  it('keeps scheme, host and port only', () => {
    expect(hostOf('wss://user:pw@cloud.test:8443/devtools/browser/id?token=abc')).toBe(
      'wss://cloud.test:8443',
    );
    expect(hostOf('nonsense')).toBe('(not a valid URL)');
    expect(hostsIn('connecting to ws://127.0.0.1:9222/devtools/browser/abc failed')).toBe(
      'connecting to ws://127.0.0.1:9222 failed',
    );
  });
});
