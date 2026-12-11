import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hostCamoufoxOs, IDENTITY_FILE, loadOrCreateIdentity, screenBounds, screenFits } from '.';

const viewport = { width: 1440, height: 900 };
const fingerprint = { navigator: { language: 'en-GB', userAgent: 'Firefox' } };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'humanjs-identity-'));
});

describe('hostCamoufoxOs', () => {
  it.each([
    ['darwin', 'macos'],
    ['win32', 'windows'],
    ['linux', 'linux'],
  ] as const)('maps %s to %s', (platform, os) => {
    expect(hostCamoufoxOs(platform)).toBe(os);
  });
});

describe('loadOrCreateIdentity', () => {
  it('draws an identity once and saves it in the profile', async () => {
    const generate = vi.fn().mockResolvedValue(fingerprint);
    const identity = await loadOrCreateIdentity(dir, viewport, generate, 'macos');

    expect(generate).toHaveBeenCalledWith('macos', viewport);
    expect(identity).toEqual({ version: 1, os: 'macos', locale: 'en-GB', fingerprint });
    const file = join(dir, IDENTITY_FILE);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(identity);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('reuses the saved identity instead of drawing a new one', async () => {
    const first = await loadOrCreateIdentity(dir, viewport, async () => fingerprint, 'macos');
    const generate = vi.fn();
    const second = await loadOrCreateIdentity(dir, viewport, generate, 'linux');

    expect(generate).not.toHaveBeenCalled();
    expect(second).toEqual(first);
  });

  it('creates the profile directory when it does not exist yet', async () => {
    const nested = join(dir, 'a', 'b');
    await loadOrCreateIdentity(nested, viewport, async () => fingerprint, 'macos');
    expect(statSync(join(nested, IDENTITY_FILE)).isFile()).toBe(true);
  });

  it('falls back to en-US when the fingerprint names no language', async () => {
    const identity = await loadOrCreateIdentity(dir, viewport, async () => ({}), 'linux');
    expect(identity.locale).toBe('en-US');
  });

  it.each([
    ['not json', 'is not valid JSON'],
    [JSON.stringify({ version: 2 }), 'has an unknown format'],
    [
      JSON.stringify({ version: 1, os: 'beos', locale: 'en-US', fingerprint: {} }),
      'names no known OS',
    ],
    [JSON.stringify({ version: 1, os: 'macos', locale: '', fingerprint: {} }), 'has no locale'],
    [JSON.stringify({ version: 1, os: 'macos', locale: 'en-US' }), 'has no fingerprint'],
  ])('refuses a broken file rather than silently redrawing (%s)', async (content, why) => {
    writeFileSync(join(dir, IDENTITY_FILE), content);
    const generate = vi.fn();
    await expect(loadOrCreateIdentity(dir, viewport, generate)).rejects.toThrow(why);
    expect(generate).not.toHaveBeenCalled();
  });
});

describe('screenBounds', () => {
  const display = { width: 1512, height: 982 };

  it('keeps the screen between the window and the monitor', () => {
    expect(screenBounds(viewport, display)).toEqual({
      minWidth: 1440,
      minHeight: 900,
      maxWidth: 1512,
      maxHeight: 982,
    });
  });

  it('lets the monitor win when the window is larger than it', () => {
    expect(screenBounds({ width: 1920, height: 1080 }, display)).toEqual({
      maxWidth: 1512,
      maxHeight: 982,
    });
  });

  it('bounds only from below when the monitor cannot be probed', () => {
    expect(screenBounds(viewport, null)).toEqual({ minWidth: 1440, minHeight: 900 });
  });
});

describe('screenFits', () => {
  const display = { width: 1512, height: 982 };

  it.each([
    [{ screen: { width: 1512, height: 982 } }, true],
    [{ screen: { width: 1710, height: 1107 } }, false],
    [{ screen: { width: 1512, height: 1107 } }, false],
    [{}, false],
  ])('checks %j against the monitor', (fingerprint, fits) => {
    expect(screenFits(fingerprint, display)).toBe(fits);
  });

  it('accepts any screen when the monitor cannot be probed', () => {
    expect(screenFits({}, null)).toBe(true);
  });
});
