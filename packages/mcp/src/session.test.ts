import { describe, expect, it } from 'vitest';
import { navigationTimeoutMs, targetShiftNote } from './session';

describe('navigationTimeoutMs', () => {
  it("never drops below Playwright's 30s", () => {
    expect(navigationTimeoutMs(5000)).toBe(30_000);
  });

  it('follows a longer action timeout', () => {
    expect(navigationTimeoutMs(45_000)).toBe(45_000);
  });

  it('keeps 0 as "wait forever"', () => {
    expect(navigationTimeoutMs(0)).toBe(0);
  });
});

describe('targetShiftNote', () => {
  it('says the action landed, why the page is suspect, and what to do', () => {
    const note = targetShiftNote('target moved 60px down while the cursor was on its way to it');
    expect(note).toMatch(/^note: the target moved 60px down/);
    expect(note).toContain('take a fresh one before acting on coordinates');
  });
});
