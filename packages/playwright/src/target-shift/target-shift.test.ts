import { describe, expect, it, vi } from 'vitest';
import { describeTargetShifts, targetShiftReporter } from './index';

describe('describeTargetShifts', () => {
  it('names the direction and distance of a single shift', () => {
    expect(describeTargetShifts([{ dx: 0, dy: 60 }])).toBe(
      'target moved 60px down while the cursor was on its way to it',
    );
    expect(describeTargetShifts([{ dx: -40, dy: 0 }])).toBe(
      'target moved 40px left while the cursor was on its way to it',
    );
  });

  it('names both axes when the target moved diagonally', () => {
    expect(describeTargetShifts([{ dx: 40.4, dy: -11.6 }])).toBe(
      'target moved 40px right and 12px up while the cursor was on its way to it',
    );
  });

  it('lists every re-aim in order when there were several', () => {
    expect(
      describeTargetShifts([
        { dx: 0, dy: 60 },
        { dx: 0, dy: 20 },
      ]),
    ).toBe(
      'target moved 2 times while the cursor was on its way to it (60px down, then 20px down)',
    );
  });

  it('does not print an empty distance for a shift that rounds to nothing', () => {
    expect(describeTargetShifts([{ dx: 0.4, dy: 0.4 }])).toContain('less than a pixel');
  });
});

describe('targetShiftReporter', () => {
  const run = (params: Record<string, unknown>, targetShifts?: { dx: number; dy: number }[]) => {
    const report = vi.fn();
    const plugin = targetShiftReporter(report);
    plugin.afterAction?.(
      { type: 'click', params },
      { type: 'click', durationMs: 1, ...(targetShifts ? { targetShifts } : {}) },
    );
    return report;
  };

  it('reports one line naming the action and its target', () => {
    const report = run({ target: '#save' }, [{ dx: 0, dy: 60 }]);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(
      'click #save: target moved 60px down while the cursor was on its way to it',
    );
  });

  it('falls back to the drag source when there is no single target', () => {
    const report = run({ from: '#handle', to: '#zone' }, [{ dx: 0, dy: 50 }]);
    expect(report.mock.calls[0]?.[0]).toMatch(/^click #handle: /);
  });

  it('stays silent when the page held still', () => {
    expect(run({ target: '#save' })).not.toHaveBeenCalled();
    expect(run({ target: '#save' }, [])).not.toHaveBeenCalled();
  });
});
