import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PERSIST_DIR, readEnv } from './env';

const ENV_KEYS = [
  'HUMANJS_PERSONALITY',
  'HUMANJS_SPEED',
  'HUMANJS_HEADLESS',
  'HUMANJS_OUTPUT_DIR',
  'HUMANJS_VIEWPORT',
  'HUMANJS_AUTO_INSTALL',
  'HUMANJS_PERSIST',
  'HUMANJS_USER_DATA_DIR',
  'HUMANJS_CDP_URL',
  'HUMANJS_CHANNEL',
  'HUMANJS_BROWSER',
  'HUMANJS_PROXY',
  'HUMANJS_PROXY_PASSWORD_FILE',
] as const;

describe('readEnv', () => {
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = {};
    for (const k of ENV_KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('applies sensible defaults with no env set', () => {
    const env = readEnv();
    expect(env.personality).toBe('careful');
    expect(env.speed).toBe('human');
    expect(env.headless).toBe(false);
    expect(env.autoInstall).toBe(true);
    expect(env.viewport).toEqual({ width: 1440, height: 900 });
    expect(env.browser).toEqual({ mode: 'ephemeral' });
    expect(env.channel).toBeUndefined();
    expect(env.engine).toBe('chromium');
    expect(env.outputDir).toBe(process.cwd());
  });

  describe('personality', () => {
    it('accepts a valid preset (case-insensitive)', () => {
      process.env.HUMANJS_PERSONALITY = 'Distracted';
      expect(readEnv().personality).toBe('distracted');
    });
    it('throws on an unknown preset', () => {
      process.env.HUMANJS_PERSONALITY = 'nope';
      expect(() => readEnv()).toThrow(/HUMANJS_PERSONALITY/);
    });
    it('accepts a JSON extension of a preset, labelled as custom', () => {
      process.env.HUMANJS_PERSONALITY =
        '{"extends":"distracted","speed":1.6,"typing":{"typoCorrectionProbability":0.5}}';
      expect(readEnv().personality).toEqual({
        extends: 'distracted',
        speed: 1.6,
        typing: { typoCorrectionProbability: 0.5 },
        name: 'custom (distracted)',
      });
    });
    it('keeps an explicit name on a JSON extension', () => {
      process.env.HUMANJS_PERSONALITY = '{"extends":"careful","name":"newbie"}';
      expect(readEnv().personality).toMatchObject({ name: 'newbie' });
    });
    it.each([
      ['malformed JSON', '{"extends":'],
      ['a missing extends', '{"typing":{}}'],
      ['an unknown preset in extends', '{"extends":"grandma"}'],
      ['an unknown top-level key', '{"extends":"careful","typng":{}}'],
      ['a misspelt facet field', '{"extends":"careful","typing":{"typoProb":0.1}}'],
      ['a wrong value type', '{"extends":"careful","typing":{"typoProbability":"lots"}}'],
      ['a probability above 1', '{"extends":"careful","typing":{"typoProbability":2}}'],
      ['a non-positive speed', '{"extends":"careful","speed":0}'],
    ])('rejects %s', (_label, raw) => {
      process.env.HUMANJS_PERSONALITY = raw;
      expect(() => readEnv()).toThrow(/HUMANJS_PERSONALITY JSON is invalid/);
    });
  });

  describe('proxy', () => {
    it('is absent by default', () => {
      expect(readEnv().proxy).toBeUndefined();
    });
    it('splits credentials out of a proxy URL', () => {
      process.env.HUMANJS_PROXY = 'http://brd-customer-x-zone-y:p%40ss@brd.superproxy.io:44445';
      expect(readEnv().proxy).toEqual({
        server: 'http://brd.superproxy.io:44445',
        username: 'brd-customer-x-zone-y',
        password: 'p@ss',
      });
    });
    it('takes a bare host:port as http', () => {
      process.env.HUMANJS_PROXY = 'proxy.local:8080';
      expect(readEnv().proxy).toEqual({ server: 'http://proxy.local:8080' });
    });
    it('reads the password from HUMANJS_PROXY_PASSWORD_FILE, dropping a trailing newline', () => {
      const file = join(mkdtempSync(join(tmpdir(), 'humanjs-proxy-')), 'pass');
      writeFileSync(file, 's3cret\n');
      process.env.HUMANJS_PROXY = 'http://user@proxy.local:8080';
      process.env.HUMANJS_PROXY_PASSWORD_FILE = file;
      expect(readEnv().proxy).toEqual({
        server: 'http://proxy.local:8080',
        username: 'user',
        password: 's3cret',
      });
    });
    it('rejects an unsupported scheme', () => {
      process.env.HUMANJS_PROXY = 'ftp://proxy.local:21';
      expect(() => readEnv()).toThrow(/scheme "ftp"/);
    });
    it('rejects a proxy without a port', () => {
      process.env.HUMANJS_PROXY = 'http://proxy.local';
      expect(() => readEnv()).toThrow(/needs a port/);
    });
    it('never echoes the raw value in an error', () => {
      process.env.HUMANJS_PROXY = 'http://user:hunter2@[bad';
      expect(() => readEnv()).toThrow(/not a valid proxy URL/);
      expect(() => readEnv()).not.toThrow(/hunter2/);
    });
    it('rejects a password file without a proxy', () => {
      process.env.HUMANJS_PROXY_PASSWORD_FILE = '/tmp/whatever';
      expect(() => readEnv()).toThrow(/HUMANJS_PROXY is not/);
    });
    it('rejects a proxy combined with CDP attach', () => {
      process.env.HUMANJS_PROXY = 'proxy.local:8080';
      process.env.HUMANJS_CDP_URL = 'http://localhost:9222';
      expect(() => readEnv()).toThrow(/cannot be combined with HUMANJS_CDP_URL/);
    });
  });

  describe('speed', () => {
    it('accepts a valid speed', () => {
      process.env.HUMANJS_SPEED = 'instant';
      expect(readEnv().speed).toBe('instant');
    });
    it('throws on an invalid speed', () => {
      process.env.HUMANJS_SPEED = 'turbo';
      expect(() => readEnv()).toThrow(/HUMANJS_SPEED/);
    });
  });

  describe('booleans', () => {
    it('parses truthy/falsy spellings', () => {
      process.env.HUMANJS_HEADLESS = 'true';
      process.env.HUMANJS_AUTO_INSTALL = '0';
      const env = readEnv();
      expect(env.headless).toBe(true);
      expect(env.autoInstall).toBe(false);
    });
    it('throws on a non-boolean', () => {
      process.env.HUMANJS_HEADLESS = 'maybe';
      expect(() => readEnv()).toThrow(/boolean/i);
    });
  });

  describe('viewport', () => {
    it('parses WIDTHxHEIGHT', () => {
      process.env.HUMANJS_VIEWPORT = '1920x1080';
      expect(readEnv().viewport).toEqual({ width: 1920, height: 1080 });
    });
    it('throws on a malformed value', () => {
      process.env.HUMANJS_VIEWPORT = 'huge';
      expect(() => readEnv()).toThrow(/HUMANJS_VIEWPORT/);
    });
  });

  describe('browser config precedence', () => {
    it('CDP wins over everything', () => {
      process.env.HUMANJS_CDP_URL = 'http://localhost:9222';
      process.env.HUMANJS_USER_DATA_DIR = '/data';
      process.env.HUMANJS_PERSIST = 'true';
      expect(readEnv().browser).toEqual({ mode: 'cdp', cdpUrl: 'http://localhost:9222' });
    });

    it('explicit user-data-dir → persistent', () => {
      process.env.HUMANJS_USER_DATA_DIR = '/data';
      expect(readEnv().browser).toEqual({ mode: 'persistent', userDataDir: '/data' });
    });

    it('HUMANJS_PERSIST=true → persistent with the default dir', () => {
      process.env.HUMANJS_PERSIST = 'true';
      expect(readEnv().browser).toEqual({ mode: 'persistent', userDataDir: DEFAULT_PERSIST_DIR });
    });

    it('nothing set → ephemeral', () => {
      expect(readEnv().browser).toEqual({ mode: 'ephemeral' });
    });
  });

  it('passes through the channel', () => {
    process.env.HUMANJS_CHANNEL = 'chrome';
    expect(readEnv().channel).toBe('chrome');
  });

  describe('engine', () => {
    it('accepts firefox (case-insensitive)', () => {
      process.env.HUMANJS_BROWSER = 'Firefox';
      expect(readEnv().engine).toBe('firefox');
    });

    it('throws on an unsupported engine', () => {
      process.env.HUMANJS_BROWSER = 'webkit';
      expect(() => readEnv()).toThrow(/HUMANJS_BROWSER/);
    });

    it('rejects a channel with firefox (channels are Chromium-only)', () => {
      process.env.HUMANJS_BROWSER = 'firefox';
      process.env.HUMANJS_CHANNEL = 'chrome';
      expect(() => readEnv()).toThrow(/HUMANJS_CHANNEL.*Chromium/i);
    });

    it('rejects CDP attach with firefox (CDP is Chromium-only)', () => {
      process.env.HUMANJS_BROWSER = 'firefox';
      process.env.HUMANJS_CDP_URL = 'http://localhost:9222';
      expect(() => readEnv()).toThrow(/HUMANJS_CDP_URL.*Chromium/i);
    });

    it('allows a persistent profile with firefox', () => {
      process.env.HUMANJS_BROWSER = 'firefox';
      process.env.HUMANJS_PERSIST = 'true';
      expect(readEnv().browser).toEqual({ mode: 'persistent', userDataDir: DEFAULT_PERSIST_DIR });
    });

    it('accepts camoufox', () => {
      process.env.HUMANJS_BROWSER = 'camoufox';
      expect(readEnv().engine).toBe('camoufox');
    });

    it('rejects a channel with camoufox', () => {
      process.env.HUMANJS_BROWSER = 'camoufox';
      process.env.HUMANJS_CHANNEL = 'chrome';
      expect(() => readEnv()).toThrow(/HUMANJS_CHANNEL.*Chromium/i);
    });

    it('rejects CDP attach with camoufox', () => {
      process.env.HUMANJS_BROWSER = 'camoufox';
      process.env.HUMANJS_CDP_URL = 'http://localhost:9222';
      expect(() => readEnv()).toThrow(/HUMANJS_CDP_URL.*Chromium/i);
    });
  });
});
