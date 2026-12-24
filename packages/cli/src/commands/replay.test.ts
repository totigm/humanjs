import type { Timeline } from '@humanjs/playwright';
import { describe, expect, it } from 'vitest';
import {
  checkSecrets,
  formatDuration,
  formatStep,
  formatSummary,
  navigationProblem,
  succeeded,
} from './replay';

describe('formatDuration', () => {
  it('uses ms below a second', () => {
    expect(formatDuration(840)).toBe('840ms');
  });

  it('switches to seconds at a second', () => {
    expect(formatDuration(1000)).toBe('1.0s');
    expect(formatDuration(18340)).toBe('18.3s');
  });
});

const pass = (index: number, type: string) => ({ index, type, status: 'pass' as const });
const skip = (index: number, type: string) => ({
  index,
  type,
  status: 'skipped' as const,
  reason: 'the text was not recorded',
});
const fail = (index: number, type: string) => ({
  index,
  type,
  status: 'fail' as const,
  error: 'locator.click: Timeout 5000ms exceeded.\nCall log:\n  - waiting',
});

describe('formatStep', () => {
  it('gives a check mark only to a step that was performed', () => {
    expect(formatStep(pass(0, 'goto'), 12)).toBe('  ✓   1  goto');
    expect(formatStep(skip(9, 'type'), 12)).toBe(
      '  –  10  type  skipped: the text was not recorded',
    );
    expect(formatStep(fail(1, 'click'), 2)).toBe(
      '  ✗  2  click\n        locator.click: Timeout 5000ms exceeded.',
    );
  });

  it('prints text from the page or the file without its escape sequences', () => {
    const hostile = {
      ...fail(0, 'click'),
      error: "waiting for '\u001b[2J\u001b]0;title\u0007#go'",
    };
    expect(formatStep(hostile, 1)).toBe("  ✗  1  click\n        waiting for '#go'");
  });
});

describe('formatSummary', () => {
  it('reports a clean run', () => {
    expect(formatSummary([pass(0, 'goto'), pass(1, 'click')], 2, 18340)).toBe(
      'PASS  2 steps · 18.3s',
    );
  });

  it('does not pluralise a single step', () => {
    expect(formatSummary([pass(0, 'goto')], 1, 500)).toBe('PASS  1 step · 500ms');
  });

  it('names the failing step in one-based terms, as printed', () => {
    // The reader is looking at "✗  2  type" above; the summary has to agree.
    expect(formatSummary([pass(0, 'goto'), fail(1, 'type')], 12, 4200)).toBe(
      'FAIL  step 2 of 12 (type) · 4.2s',
    );
  });

  it('counts skipped steps instead of folding them into the total', () => {
    const steps = [pass(0, 'goto'), skip(1, 'type'), pass(2, 'click')];
    expect(formatSummary(steps, 3, 500)).toBe('PASS  2 of 3 steps, 1 skipped · 500ms');
    expect(formatSummary([skip(0, 'type'), fail(1, 'click')], 3, 500)).toBe(
      'FAIL  step 2 of 3 (click), 1 skipped · 500ms',
    );
  });
});

describe('succeeded', () => {
  it('needs something to have run, and nothing to have failed', () => {
    expect(succeeded([pass(0, 'goto'), skip(1, 'type')])).toBe(true);
    expect(succeeded([pass(0, 'goto'), fail(1, 'type')])).toBe(false);
  });

  it('does not call a run that performed nothing a success', () => {
    const steps = [skip(0, 'type')];
    expect(succeeded(steps)).toBe(false);
    expect(formatSummary(steps, 1, 90)).toBe('FAIL  nothing was replayed, 1 skipped · 90ms');
  });
});

describe('navigationProblem', () => {
  it.each(['goto', 'reload', 'goBack', 'goForward'])(
    'fails a %s that got an error page',
    (type) => {
      expect(navigationProblem(type, 500)).toContain('The site answered 500');
      expect(navigationProblem(type, undefined)).toBeUndefined();
    },
  );

  it('leaves the answer to a form to the steps after it', () => {
    expect(navigationProblem('click', 422)).toBeUndefined();
  });
});

describe('checkSecrets', () => {
  const timeline = {
    events: [{ type: 'type', params: { target: '#p', length: 3, secret: 'APP_PASSWORD' } }],
  } as unknown as Timeline;

  it('stops at a variable that was not allowed, and says how to allow it', () => {
    expect(() => checkSecrets(timeline, ['APP_USER'], 'flow.json')).toThrow(
      /flow\.json .*APP_PASSWORD\.\n.*--secret APP_PASSWORD\./,
    );
    expect(() => checkSecrets(timeline, ['APP_PASSWORD'], 'flow.json')).not.toThrow();
  });
});
