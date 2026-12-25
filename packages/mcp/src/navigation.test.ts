import { describe, expect, it } from 'vitest';
import { assertNavigable } from './navigation';

describe('assertNavigable', () => {
  it('lets the web and a blank page through', () => {
    for (const url of ['http://localhost:3000/a?b#c', 'https://example.com', 'about:blank']) {
      expect(() => assertNavigable(url, false)).not.toThrow();
    }
  });

  it('opens local files only when the environment allows them', () => {
    expect(() => assertNavigable('file:///tmp/page.html', false)).toThrow(
      /HUMANJS_ALLOW_FILE_URLS/,
    );
    expect(() => assertNavigable('FILE:///tmp/page.html', false)).toThrow(
      /HUMANJS_ALLOW_FILE_URLS/,
    );
    expect(() => assertNavigable('file:///tmp/page.html', true)).not.toThrow();
  });

  it('refuses everything else, whatever the setting', () => {
    for (const url of [
      'chrome://settings',
      'view-source:https://example.com',
      'javascript:alert(1)',
      'data:text/html,hi',
      'about:config',
      'ftp://example.com/a',
    ]) {
      expect(() => assertNavigable(url, true)).toThrow(/Use http or https/);
    }
  });
});
