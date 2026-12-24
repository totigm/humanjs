import { describe, expect, it } from 'vitest';
import { normalizeUrl, parseArgs, parseViewport, parseViewportList, UsageError } from './args';

describe('parseArgs', () => {
  it('defaults to help with no arguments', () => {
    expect(parseArgs([]).command).toBe('help');
  });

  it('reads the command and its target', () => {
    const parsed = parseArgs(['demo', 'https://example.com']);
    expect(parsed.command).toBe('demo');
    expect(parsed.target).toBe('https://example.com');
  });

  it('runs headed by default — the point of demo is watching it', () => {
    expect(parseArgs(['demo', 'https://example.com']).options.headless).toBe(false);
  });

  it('accepts --flag value and --flag=value alike', () => {
    const spaced = parseArgs(['demo', 'u', '--personality', 'fast']);
    const inline = parseArgs(['demo', 'u', '--personality=fast']);
    expect(spaced.options.personality).toBe('fast');
    expect(inline.options.personality).toBe('fast');
  });

  it('lets --headless override the default', () => {
    expect(parseArgs(['run', 'f.ts', '--headless']).options.headless).toBe(true);
  });

  it('collects every option in one pass', () => {
    const { options } = parseArgs([
      'run',
      'flow.ts',
      '--speed=fast',
      '--seed=abc',
      '--record=out.gif',
      '--viewport=800x600',
    ]);
    expect(options.speed).toBe('fast');
    expect(options.seed).toBe('abc');
    expect(options.record).toBe('out.gif');
    expect(options.viewport).toEqual({ width: 800, height: 600 });
  });

  it('parses --timeout as milliseconds', () => {
    expect(parseArgs(['replay', 'f.json', '--timeout', '5000']).options.timeoutMs).toBe(5000);
  });

  it('leaves timeoutMs undefined so Playwright keeps its own default', () => {
    expect(parseArgs(['replay', 'f.json']).options.timeoutMs).toBeUndefined();
  });

  it.each([['0'], ['abc'], ['-1'], ['Infinity'], ['2147483648']])('rejects --timeout=%s', (bad) => {
    expect(() => parseArgs(['replay', 'f.json', `--timeout=${bad}`])).toThrow(/Invalid --timeout/);
  });

  it('treats a bare negative as a missing value, since it looks like a flag', () => {
    expect(() => parseArgs(['replay', 'f.json', '--timeout', '-1'])).toThrow(
      /--timeout needs a value/,
    );
  });

  it('reads the folder replay may attach files from', () => {
    expect(parseArgs(['replay', 'f.json', '--upload-dir', 'cv']).options.uploadDir).toBe('cv');
    expect(parseArgs(['replay', 'f.json']).options.uploadDir).toBeUndefined();
  });

  it('accepts replay as a command', () => {
    expect(parseArgs(['replay', 'flow.json']).command).toBe('replay');
  });

  it('accepts compare as a command', () => {
    expect(parseArgs(['compare', 'https://example.com']).command).toBe('compare');
  });

  it('accepts check as a command', () => {
    expect(parseArgs(['check', 'https://example.com']).command).toBe('check');
  });

  it('parses the media emulation flags', () => {
    const { options } = parseArgs([
      'demo',
      'u',
      '--reduced-motion',
      '--color-scheme=dark',
      '--forced-colors',
    ]);
    expect(options.reducedMotion).toBe(true);
    expect(options.colorScheme).toBe('dark');
    expect(options.forcedColors).toBe(true);
  });

  it('rejects a colour scheme that is not light or dark', () => {
    expect(() => parseArgs(['demo', 'u', '--color-scheme', 'sepia'])).toThrow(
      /Unknown --color-scheme "sepia".*light, dark/s,
    );
  });

  it('reads --out for check output', () => {
    expect(parseArgs(['check', 'u', '--out', 'shots']).options.outDir).toBe('shots');
  });

  it('leaves personality and speed unset when not passed', () => {
    // replay reads this to tell "not specified" from "set to the default",
    // so it can honour what the timeline recorded.
    const { options } = parseArgs(['replay', 'f.json']);
    expect(options.personality).toBeUndefined();
    expect(options.speed).toBeUndefined();
  });

  it.each([['-h'], ['--help']])('treats %s as the help command', (flag) => {
    expect(parseArgs([flag]).command).toBe('help');
  });

  it.each([['-v'], ['--version']])('treats %s as the version command', (flag) => {
    expect(parseArgs([flag]).command).toBe('version');
  });

  describe('rejections name the bad value and the alternatives', () => {
    it('rejects an unknown command', () => {
      expect(() => parseArgs(['recrod'])).toThrow(
        /Unknown command "recrod".*demo, compare, check, run, replay/s,
      );
    });

    it('rejects an unknown personality', () => {
      expect(() => parseArgs(['demo', 'u', '--personality', 'grandma'])).toThrow(
        /Unknown --personality "grandma".*careful, fast, distracted, precise/s,
      );
    });

    it('rejects an unknown speed', () => {
      expect(() => parseArgs(['demo', 'u', '--speed', 'turbo'])).toThrow(/human, fast, instant/);
    });

    it('rejects an unknown flag and points at help', () => {
      expect(() => parseArgs(['demo', 'u', '--fast'])).toThrow(
        /Unknown flag "--fast".*humanjs help/s,
      );
    });

    it('rejects a flag with no value', () => {
      expect(() => parseArgs(['demo', 'u', '--seed'])).toThrow(/--seed needs a value/);
    });

    it('does not swallow the next flag as a value', () => {
      expect(() => parseArgs(['demo', 'u', '--seed', '--headless'])).toThrow(
        /--seed needs a value/,
      );
    });

    it('rejects a third positional argument', () => {
      expect(() => parseArgs(['demo', 'a', 'b'])).toThrow(/Unexpected extra argument "b"/);
    });

    it('throws UsageError, so the entry point can skip the stack trace', () => {
      expect(() => parseArgs(['nope'])).toThrow(UsageError);
    });
  });
});

describe('parseViewport', () => {
  it('parses WIDTHxHEIGHT', () => {
    expect(parseViewport('1440x900')).toEqual({ width: 1440, height: 900 });
  });

  it('accepts the multiplication sign, which is what design tools copy', () => {
    expect(parseViewport('390×844')).toEqual({ width: 390, height: 844 });
  });

  it('tolerates spaces around the separator', () => {
    expect(parseViewport(' 800 x 600 ')).toEqual({ width: 800, height: 600 });
  });

  it.each([['1440'], ['1440x'], ['axb'], ['0x600'], ['-1x9']])(
    'rejects %s with an example of the right shape',
    (bad) => {
      expect(() => parseViewport(bad)).toThrow(/--viewport/);
    },
  );
});

describe('parseViewportList', () => {
  it('parses a single size into a one-entry list', () => {
    expect(parseViewportList('1440x900')).toEqual([{ width: 1440, height: 900 }]);
  });

  it('parses a comma-separated sweep', () => {
    expect(parseViewportList('1440x900,390x844')).toEqual([
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]);
  });

  it('collapses duplicates, since running a size twice writes the same file twice', () => {
    expect(parseViewportList('800x600,800x600')).toHaveLength(1);
  });

  it('rejects the whole list when one entry is malformed', () => {
    expect(() => parseViewportList('1440x900,nope')).toThrow(/--viewport/);
  });
});

describe('parseArgs viewports', () => {
  it('defaults to exactly one viewport', () => {
    expect(parseArgs(['demo', 'u']).viewports).toHaveLength(1);
  });

  it('exposes every requested size', () => {
    expect(parseArgs(['demo', 'u', '--viewport', '1440x900,390x844']).viewports).toHaveLength(2);
  });

  it('keeps options.viewport pointing at the first, for single-size callers', () => {
    const parsed = parseArgs(['demo', 'u', '--viewport=1440x900,390x844']);
    expect(parsed.options.viewport).toEqual({ width: 1440, height: 900 });
  });
});

describe('flags that are on or off', () => {
  it.each([
    '--headless',
    '--headed',
    '--reduced-motion',
    '--forced-colors',
    '--help',
    '-h',
    '--version',
    '-v',
  ])('%s refuses a value rather than ignoring it', (flag) => {
    // `--headless=false` used to turn headless on.
    for (const value of ['false', 'true', '']) {
      expect(() => parseArgs(['demo', 'u', `${flag}=${value}`])).toThrow(UsageError);
      expect(() => parseArgs(['demo', 'u', `${flag}=${value}`])).toThrow(/takes no value/);
    }
  });

  it('says how to get what --headless=false was after', () => {
    expect(() => parseArgs(['demo', 'u', '--headless=false'])).toThrow(/--headed/);
  });
});

describe('a flag the command does nothing with', () => {
  it.each([
    ['compare', '--speed', 'fast'],
    ['compare', '--out', 'shots'],
    ['demo', '--out', 'shots'],
    ['run', '--out', 'shots'],
    ['replay', '--out', 'shots'],
    ['check', '--record', 'a.gif'],
    ['check', '--personality', 'fast'],
    ['check', '--speed', 'fast'],
    ['check', '--seed', 'a'],
    ['check', '--color-scheme', 'dark'],
    ['check', '--reduced-motion'],
    ['check', '--forced-colors'],
  ])('is refused: %s %s', (command, flag, ...value) => {
    // Wherever it is, also before the command it does not belong to.
    for (const argv of [
      [command, 'x', flag, ...value],
      [flag, ...value, command, 'x'],
    ]) {
      expect(() => parseArgs(argv)).toThrow(UsageError);
      expect(() => parseArgs(argv)).toThrow(`${command} does not use ${flag}. It takes: --headed,`);
    }
  });

  it('is no reason to refuse help', () => {
    expect(parseArgs(['compare', '--speed', 'fast', '--help']).command).toBe('help');
  });
});

describe('normalizeUrl', () => {
  it.each([
    ['example.com', 'https://example.com'],
    ['example.com/a?b=c#d', 'https://example.com/a?b=c#d'],
    ['example.com:8443', 'https://example.com:8443'],
    // This machine: a dev server, which rarely speaks TLS.
    ['localhost', 'http://localhost'],
    ['localhost:3000', 'http://localhost:3000'],
    ['LOCALHOST:3000/path', 'http://LOCALHOST:3000/path'],
    ['shop.localhost:3000', 'http://shop.localhost:3000'],
    ['127.0.0.1:8080', 'http://127.0.0.1:8080'],
    ['[::1]:8080', 'http://[::1]:8080'],
    // Not this machine, whatever it starts with.
    ['localhost.example.com', 'https://localhost.example.com'],
    ['notlocalhost', 'https://notlocalhost'],
  ])('reads %s as %s', (typed, url) => {
    expect(normalizeUrl(typed)).toBe(url);
  });

  it.each([
    'http://example.com',
    'https://localhost:3000',
    'file:///tmp/page.html',
    'data:text/html,<p>x',
    'about:blank',
  ])('leaves %s alone', (url) => {
    expect(normalizeUrl(url)).toBe(url);
  });

  it.each(['not a url', 'http://', 'example.com:port', ''])('refuses %j', (typed) => {
    expect(() => normalizeUrl(typed)).toThrow(UsageError);
    expect(() => normalizeUrl(typed)).toThrow(/is not a URL/);
  });
});

describe('parseArgs for replay', () => {
  it('takes the folder and the variables a timeline may use', () => {
    const { options } = parseArgs([
      'replay',
      'f.json',
      '--upload-dir',
      'files',
      '--secret',
      'A_USER',
      '--secret=A_KEY',
    ]);
    expect(options).toMatchObject({ uploadDir: 'files', secrets: ['A_USER', 'A_KEY'] });
  });

  it('wants the name of a variable, and does not repeat what it got instead', () => {
    const wrong = () => parseArgs(['replay', 'f.json', '--secret', 'A_KEY=hunter2']);
    expect(wrong).toThrow(/name of an environment variable/);
    expect(wrong).not.toThrow(/hunter2/);
  });

  it('tells a size that was asked for from the default', () => {
    expect(parseArgs(['replay', 'f.json']).options.viewportGiven).toBeUndefined();
    expect(parseArgs(['replay', 'f.json', '--viewport=1280x800']).options.viewportGiven).toBe(true);
  });
});

describe('--my-browser', () => {
  const parse = (...argv: string[]) => parseArgs(argv);

  it('takes the browser that is open, or the one it is given', () => {
    expect(parse('demo', 'u').options.myBrowser).toBeUndefined();
    expect(parse('demo', 'u', '--my-browser').options.myBrowser).toBe(true);
    expect(parse('demo', 'u', '--my-browser=dia').options.myBrowser).toBe('dia');
    expect(parse('demo', 'u', '--my-browser=Chrome').options.myBrowser).toBe('chrome');
  });

  it.each(['demo', 'compare', 'run', 'replay'])('goes with %s', (command) => {
    // It has a window anyway, so asking for one changes nothing.
    expect(parse(command, 'x', '--my-browser', '--headed').options.myBrowser).toBe(true);
  });

  it.each([
    [['--headless'], 'uses a window you can see, so it does not go with --headless.'],
    [
      ['--viewport', '390x844'],
      'uses a real window, which keeps its size, so it does not go with --viewport.',
    ],
  ])('does not go with %j', (flags, reason) => {
    for (const argv of [
      ['demo', 'u', '--my-browser', ...flags],
      ['demo', 'u', ...flags, '--my-browser=dia'],
    ]) {
      expect(() => parse(...argv)).toThrow(UsageError);
      expect(() => parse(...argv)).toThrow(`--my-browser ${reason}`);
    }
  });

  it('does not go with check, which says why', () => {
    for (const flag of ['--my-browser', '--my-browser=dia']) {
      expect(() => parse('check', 'u', flag, '--headless')).toThrow(UsageError);
      expect(() => parse('check', 'u', flag, '--headless')).toThrow(
        'check opens the page in a clean profile for every condition, so it needs a browser of its own and does not go with --my-browser.',
      );
    }
  });

  it.each(['netscape', 'firefox', ''])('refuses =%s, and lists the names', (name) => {
    expect(() => parse('demo', 'u', `--my-browser=${name}`)).toThrow(UsageError);
    expect(() => parse('demo', 'u', `--my-browser=${name}`)).toThrow(
      /^--my-browser: .*chrome, .*dia/,
    );
  });

  it.each([
    ['at the end', ['demo', 'u', '--my-browser', 'dia']],
    // These two would take it for the page to open, or for the command.
    ['before the page', ['demo', '--my-browser', 'Dia', 'u']],
    ['before the command', ['--my-browser', 'dia', 'demo', 'u']],
  ])('says how to write a name that comes after a space, %s', (_, argv) => {
    expect(() => parse(...argv)).toThrow(UsageError);
    expect(() => parse(...argv)).toThrow('--my-browser=dia');
  });

  it('is no reason to refuse help', () => {
    expect(parse('check', '--my-browser', '--headless', '--help').command).toBe('help');
  });
});
