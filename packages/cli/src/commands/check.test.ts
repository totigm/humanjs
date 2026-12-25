import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseArgs } from '../args';
import { launchBrowser } from '../browser';
import {
  BASELINE_MEDIA,
  CONDITIONS,
  countChangedPixels,
  describeMovement,
  describeResult,
  judge,
  measureMovement,
  runCheck,
} from './check';

vi.mock('../browser', () => ({ launchBrowser: vi.fn() }));

describe('CONDITIONS', () => {
  it('starts from a baseline with no emulation', () => {
    expect(CONDITIONS[0]?.name).toBe('baseline');
    expect(CONDITIONS[0]?.media).toBeNull();
  });

  it("pins the baseline instead of inheriting the machine's appearance", () => {
    // A headed Chromium follows the OS: unpinned, a dark-mode Mac makes the
    // baseline dark and "dark" reads as identical on every page.
    expect(BASELINE_MEDIA).toEqual({
      colorScheme: 'light',
      reducedMotion: 'no-preference',
      forcedColors: 'none',
    });
  });

  it('has no separate light condition — light is the baseline', () => {
    expect(CONDITIONS.map((c) => c.name)).toEqual([
      'baseline',
      'dark',
      'forced-colors',
      'reduced-motion',
    ]);
  });

  it('marks reduced-motion as not provable from a still', () => {
    // The difference is in movement, not layout — claiming otherwise
    // would report "identical to baseline" as though it meant something.
    const reduced = CONDITIONS.find((c) => c.name === 'reduced-motion');
    expect(reduced?.visibleInStill).toBe(false);
  });

  it('treats every other condition as visible in a still', () => {
    for (const condition of CONDITIONS.filter((c) => c.name !== 'reduced-motion')) {
      expect(condition.visibleInStill).toBe(true);
    }
  });
});

/** The pages below are this many pixels on each side. */
const SIDE = 100;

/**
 * A screenshot the fake browser below can decode: the size where a PNG has it,
 * then a number per pixel.
 */
function screenshot(colorAt: (x: number, y: number) => number, height = SIDE): Buffer {
  const png = Buffer.alloc(24 + 4 * SIDE * height);
  png.writeUInt32BE(SIDE, 16);
  png.writeUInt32BE(height, 20);
  for (let i = 0; i < SIDE * height; i += 1) {
    png.writeUInt32LE(colorAt(i % SIDE, Math.floor(i / SIDE)), 24 + 4 * i);
  }
  return png;
}

/** Runs the comparison here, with a decoder that knows the format above. */
const workbench = {
  evaluate: async (count: (images: unknown) => unknown, images: unknown) => count(images),
} as unknown as Parameters<typeof countChangedPixels>[0];

beforeEach(() => {
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
    const png = Buffer.from(await blob.arrayBuffer());
    return { png, width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
  });
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      #png: Buffer = Buffer.alloc(0);
      getContext() {
        return {
          drawImage: (bitmap: { png: Buffer }) => {
            this.#png = bitmap.png;
          },
          getImageData: (_x: number, _y: number, width: number, height: number) => ({
            width,
            height,
            data: Uint8ClampedArray.from(this.#png.subarray(24)),
          }),
        };
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Checks one condition of a page, given how to render it with and without. */
async function check(page: {
  readonly baseline: () => Buffer;
  readonly condition: () => Buffer;
}): Promise<{ verdict: string; line: string }> {
  const baseline = page.baseline();
  const { again, ...movement } = await measureMovement(workbench, baseline, async () =>
    page.baseline(),
  );
  const changed = await countChangedPixels(workbench, baseline, page.condition(), again);
  const verdict = judge(changed, movement);
  const result = { name: 'dark', file: 'dark.png', verdict, visibleInStill: true };
  return { verdict, line: describeResult(result, movement) };
}

const WHITE = 0xffffff;
const BLACK = 0;

/** A new number every time, as an animation that depends on nothing else gives. */
function restless(): () => number {
  let next = 1;
  return () => next++;
}

describe('the verdict on a page that holds still', () => {
  const white = () => screenshot(() => WHITE);

  it('is "identical" when nothing changes, give or take an edge pixel', async () => {
    const shifted = () => screenshot((x, y) => (y === 0 && x < 12 ? 0xfefefe : WHITE));
    for (const condition of [white, shifted]) {
      const { line } = await check({ baseline: white, condition });
      expect(line).toContain('identical to baseline — the page may have no branch for it');
    }
  });

  it('is "different" for a small but real change, such as an icon', async () => {
    const icon = () => screenshot((x, y) => (x < 20 && y < 20 ? BLACK : WHITE));
    expect((await check({ baseline: white, condition: icon })).verdict).toBe('different');
  });

  it('is "different" for another page size: something reflowed', async () => {
    const taller = () => screenshot(() => WHITE, SIDE + 1);
    expect((await check({ baseline: white, condition: taller })).verdict).toBe('different');
  });
});

describe('the verdict on a page that moves on its own', () => {
  /** A canvas on top that is never the same twice, over a plain page. */
  const withCanvas = (canvasHeight: number, color: number, next = restless()) =>
    screenshot((_, y) => (y < canvasHeight ? next() : color));

  // The canvas can be most of the page: a video at the top, an animated hero.
  it.each([20, 35, 55, 90])('is about the rest of it, under a %i%% canvas', async (height) => {
    const next = restless();
    const baseline = () => withCanvas(height, WHITE, next);

    const dark = await check({ baseline, condition: () => withCanvas(height, BLACK, next) });
    expect(dark.verdict).toBe('different');

    const ignored = await check({ baseline, condition: baseline });
    expect(ignored.verdict).toBe('same');
    // It was not compared, so it cannot be called identical.
    expect(ignored.line).not.toContain('identical');
  });

  it('finds a change much smaller than what moves', async () => {
    const next = restless();
    const outlined = () =>
      screenshot((x, y) => (y < 55 ? next() : x < 3 || x > 96 ? BLACK : WHITE));
    const { verdict } = await check({
      baseline: () => withCanvas(55, WHITE, next),
      condition: outlined,
    });
    expect(verdict).toBe('different');
  });

  it('is not fooled by things that are somewhere else on every load', async () => {
    // Two hundred specks, in new places each time: most land on pixels that
    // held still between the first two loads.
    let load = 0;
    const specks = (color: number) => {
      load += 1;
      return screenshot((x, y) => ((x + y * SIDE + load * 7) % 50 === 0 ? 0xff0000 : color));
    };
    const baseline = () => specks(WHITE);
    expect((await check({ baseline, condition: baseline })).verdict).toBe('same');
    expect((await check({ baseline, condition: () => specks(BLACK) })).verdict).toBe('different');
  });

  it('is that it cannot tell, when nothing holds still', async () => {
    const next = restless();
    const allCanvas = () => withCanvas(SIDE, WHITE, next);
    const height = restless();
    const resized = () => screenshot(() => WHITE, SIDE + height());
    for (const baseline of [allCanvas, resized]) {
      const { verdict, line } = await check({ baseline, condition: baseline });
      expect(verdict).toBe('unknown');
      expect(line).toContain('cannot tell');
    }
  });
});

describe('describeMovement', () => {
  const moving = (movingPixels: number | null) => ({
    movingPixels,
    strayPixels: 0,
    totalPixels: 1000,
  });

  it('says nothing about a page that holds still', () => {
    expect(describeMovement(moving(0))).toBeNull();
    expect(describeMovement(moving(10))).toBeNull();
  });

  it('says how much of the page is left out', () => {
    expect(describeMovement(moving(550))).toContain('55% of it');
    expect(describeMovement(moving(550))).toContain('left out of the comparison');
  });

  it('warns when the page does not even come out the same size twice', () => {
    expect(describeMovement(moving(null))).toContain('nothing can be told');
  });
});

describe('describeResult', () => {
  const still = { movingPixels: 0, strayPixels: 0, totalPixels: 100 };
  const base = { file: 'out/x.png', verdict: 'same', visibleInStill: true } as const;

  it('states the baseline plainly, with no verdict', () => {
    const line = describeResult({ ...base, name: 'baseline' }, still);
    expect(line).toContain('out/x.png');
    expect(line).not.toContain('identical');
  });

  it('confirms a condition the page responds to', () => {
    expect(describeResult({ ...base, name: 'dark', verdict: 'different' }, still)).toContain(
      'renders differently from baseline',
    );
  });

  it('refuses to render a verdict for reduced motion', () => {
    const line = describeResult({ ...base, name: 'reduced-motion', visibleInStill: false }, still);
    expect(line).toContain('a still cannot show this');
    expect(line).toContain('--reduced-motion --record');
    expect(line).not.toContain('identical to baseline');
  });
});

describe('runCheck', () => {
  let outDir: string;

  beforeEach(async () => {
    outDir = await mkdtemp(join(tmpdir(), 'humanjs-check-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(outDir, { recursive: true, force: true });
  });

  interface Media {
    readonly colorScheme: string;
    readonly forcedColors: string;
  }

  /**
   * Checks a page, given its color for each visit, and returns the report.
   * `profile` is what the page left in the browser on earlier visits.
   */
  async function report(
    colorFor: (media: Media, profile: Map<string, string>) => number,
    status = 200,
  ): Promise<{ text: string; passed: boolean }> {
    vi.mocked(launchBrowser).mockImplementation(async ({ highContrast }) => {
      const newContext = async (media: Media) => {
        const profile = new Map<string, string>();
        const newPage = async () => ({
          ...workbench,
          clock: { install: async () => {}, pauseAt: async () => {}, runFor: async () => {} },
          goto: async () => ({ status: () => status }),
          // As Chromium does: a full page comes out in the colors the browser
          // was started with, whatever the page was told to emulate.
          screenshot: async () =>
            screenshot(() =>
              colorFor({ ...media, forcedColors: highContrast ? 'active' : 'none' }, profile),
            ),
        });
        return { newPage, setDefaultTimeout: () => {}, close: async () => {} };
      };
      const browser = {
        newContext,
        newPage: async () => workbench,
        close: async () => {},
      };
      return browser as unknown as Awaited<ReturnType<typeof launchBrowser>>;
    });

    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { options } = parseArgs(['check', 'https://example.test', '--out', outDir]);
    const passed = await runCheck('https://example.test', options);
    return { passed, text: log.mock.calls.join('\n') };
  }

  /** What the report says about one condition. */
  const verdictOn = (name: string, text: string): string =>
    text
      .slice(text.indexOf(`  ${name}`))
      .split('\n')
      .slice(0, 2)
      .join(' ');

  it('sees forced colors on a full page', async () => {
    const { text, passed } = await report(({ forcedColors }) =>
      forcedColors === 'active' ? BLACK : WHITE,
    );
    expect(verdictOn('forced-colors', text)).toContain('renders differently');
    expect(verdictOn('dark', text)).toContain('identical');
    expect(passed).toBe(true);
  });

  it('asks a page that remembers its first theme from scratch every time', async () => {
    const { text } = await report(({ colorScheme }, profile) => {
      const theme = profile.get('theme') ?? colorScheme;
      profile.set('theme', theme);
      return theme === 'dark' ? BLACK : WHITE;
    });
    expect(verdictOn('dark', text)).toContain('renders differently');
  });

  it('says that it looked at an error page, and does not pass', async () => {
    const { text, passed } = await report(() => WHITE, 503);
    expect(text).toContain('The site answered 503');
    expect(passed).toBe(false);
  });
});
