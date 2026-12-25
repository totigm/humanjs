import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PERSIST_DIR, namedProfileDir, readEnv } from './env';

const ENV_KEYS = [
  'HUMANJS_PERSONALITY',
  'HUMANJS_SPEED',
  'HUMANJS_HEADLESS',
  'HUMANJS_OUTPUT_DIR',
  'HUMANJS_UPLOAD_DIR',
  'HUMANJS_ALLOW_FILE_URLS',
  'HUMANJS_VIEWPORT',
  'HUMANJS_AUTO_INSTALL',
  'HUMANJS_PERSIST',
  'HUMANJS_USER_DATA_DIR',
  'HUMANJS_CDP_URL',
  'HUMANJS_MY_BROWSER',
  'HUMANJS_CHANNEL',
  'HUMANJS_ACTION_TIMEOUT',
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
    expect(env.viewport).toBeNull();
    expect(env.browser).toEqual({ mode: 'ephemeral' });
    expect(env.channel).toBeUndefined();
    expect(env.outputDir).toBe(process.cwd());
  });

  it('opens nothing on this machine to the agent unless told to', () => {
    expect(readEnv()).toMatchObject({ uploadDir: null, allowFileUrls: false });
    process.env.HUMANJS_UPLOAD_DIR = '  ';
    expect(readEnv().uploadDir).toBeNull();
    process.env.HUMANJS_UPLOAD_DIR = '/fixtures';
    process.env.HUMANJS_ALLOW_FILE_URLS = 'true';
    expect(readEnv()).toMatchObject({ uploadDir: '/fixtures', allowFileUrls: true });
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
      process.env.HUMANJS_MY_BROWSER = 'dia';
      process.env.HUMANJS_USER_DATA_DIR = '/data';
      process.env.HUMANJS_PERSIST = 'true';
      expect(readEnv().browser).toEqual({ mode: 'cdp', cdpUrl: 'http://localhost:9222' });
    });

    it('your own browser wins over a profile of ours', () => {
      process.env.HUMANJS_MY_BROWSER = 'true';
      process.env.HUMANJS_USER_DATA_DIR = '/data';
      expect(readEnv().browser).toEqual({ mode: 'mine' });
      process.env.HUMANJS_MY_BROWSER = 'false';
      expect(readEnv().browser).toEqual({ mode: 'persistent', userDataDir: '/data' });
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

  describe('HUMANJS_MY_BROWSER', () => {
    it.each([
      ['true', { mode: 'mine' }],
      ['1', { mode: 'mine' }],
      ['dia', { mode: 'mine', browser: 'dia' }],
      [' Chrome-Beta ', { mode: 'mine', browser: 'chrome-beta' }],
      ['false', { mode: 'ephemeral' }],
      ['', { mode: 'ephemeral' }],
    ])('%j', (raw, browser) => {
      process.env.HUMANJS_MY_BROWSER = raw;
      expect(readEnv().browser).toEqual(browser);
    });

    it('names itself and the browsers it takes when it is neither', () => {
      process.env.HUMANJS_MY_BROWSER = 'firefox';
      expect(() => readEnv()).toThrow(
        /^HUMANJS_MY_BROWSER="firefox" is not valid\. Firefox does not offer .*chrome, .*"true"/,
      );
    });
  });

  describe('action timeout', () => {
    it('defaults to 5s', () => {
      expect(readEnv().actionTimeoutMs).toBe(5000);
    });

    it('accepts milliseconds, and 0 for no limit', () => {
      process.env.HUMANJS_ACTION_TIMEOUT = '12000';
      expect(readEnv().actionTimeoutMs).toBe(12000);
      process.env.HUMANJS_ACTION_TIMEOUT = '0';
      expect(readEnv().actionTimeoutMs).toBe(0);
    });

    it('throws on anything else', () => {
      for (const raw of ['5s', '-1', '1.5', 'soon']) {
        process.env.HUMANJS_ACTION_TIMEOUT = raw;
        expect(() => readEnv()).toThrow(/HUMANJS_ACTION_TIMEOUT/);
      }
    });
  });

  it('passes through the channel', () => {
    process.env.HUMANJS_CHANNEL = 'chrome';
    expect(readEnv().channel).toBe('chrome');
  });
});

describe('namedProfileDir', () => {
  it('keeps every profile under ~/.humanjs, apart from the default one', () => {
    expect(namedProfileDir('work')).toBe(join(homedir(), '.humanjs', 'profiles', 'work'));
    expect(namedProfileDir('profile')).not.toBe(DEFAULT_PERSIST_DIR);
  });

  it.each(['', '.', '..', '../work', '/tmp/work', 'a/b', '~', '-x', 'a'.repeat(65)])(
    'rejects %j, which is not a name',
    (name) => {
      expect(() => namedProfileDir(name)).toThrow(/not a valid profile name/);
    },
  );
});
