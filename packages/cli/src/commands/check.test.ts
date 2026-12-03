import { describe, expect, it } from 'vitest';
import { BASELINE_MEDIA, CONDITIONS, describeNoise, describeResult, isDifferent } from './check';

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

describe('isDifferent', () => {
  const still = { differingPixels: 0, totalPixels: 1_000_000 };
  const moving = { differingPixels: 130, totalPixels: 1_000_000 };

  it('ignores a few anti-aliased pixels on a page that holds still', () => {
    expect(isDifferent({ differingPixels: 12, totalPixels: 1_000_000 }, still)).toBe(false);
  });

  it('counts a small but real change on a page that holds still', () => {
    // An icon swapped for dark mode, say: a few hundred pixels.
    expect(isDifferent({ differingPixels: 400, totalPixels: 1_000_000 }, still)).toBe(true);
  });

  it("does not let the page's own movement carry a verdict", () => {
    // The animated demo moved 130px between two baseline loads; a condition
    // that differs by about that much has not been shown to do anything.
    expect(isDifferent({ differingPixels: 150, totalPixels: 1_000_000 }, moving)).toBe(false);
  });

  it("counts a change well beyond the page's own movement", () => {
    expect(isDifferent({ differingPixels: 900_000, totalPixels: 1_000_000 }, moving)).toBe(true);
  });

  it('always counts a different page size — something reflowed', () => {
    expect(isDifferent({ differingPixels: null, totalPixels: 1_000_000 }, still)).toBe(true);
  });
});

describe('describeNoise', () => {
  it('says nothing about a page that holds still', () => {
    expect(describeNoise({ differingPixels: 0, totalPixels: 100 })).toBeNull();
    expect(describeNoise({ differingPixels: 10, totalPixels: 100 })).toBeNull();
  });

  it('says how much a moving page moves, and what that means for the verdicts', () => {
    const line = describeNoise({ differingPixels: 130, totalPixels: 100_000 });
    expect(line).toContain('130 px differ between two loads');
    expect(line).toContain('only by clearly more than that');
  });

  it('warns when the page does not even lay out the same twice', () => {
    expect(describeNoise({ differingPixels: null, totalPixels: 100 })).toContain(
      'treat them with care',
    );
  });
});

describe('describeResult', () => {
  const base = { file: 'out/x.png', changed: false, visibleInStill: true };

  it('states the baseline plainly, with no verdict', () => {
    const line = describeResult({ ...base, name: 'baseline' });
    expect(line).toContain('out/x.png');
    expect(line).not.toContain('identical');
  });

  it('flags a condition the page ignores', () => {
    expect(describeResult({ ...base, name: 'dark' })).toContain(
      'identical to baseline — the page may have no branch for it',
    );
  });

  it('confirms a condition the page responds to', () => {
    expect(describeResult({ ...base, name: 'dark', changed: true })).toContain(
      'renders differently from baseline',
    );
  });

  it('refuses to render a verdict for reduced motion', () => {
    const line = describeResult({ ...base, name: 'reduced-motion', visibleInStill: false });
    expect(line).toContain('a still cannot show this');
    expect(line).toContain('--reduced-motion --record');
    expect(line).not.toContain('identical to baseline');
  });
});
