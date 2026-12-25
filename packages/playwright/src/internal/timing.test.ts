import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPacer } from './timing';

describe('createPacer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Runs `count` steps planned `everyMs` apart, each busy for as long as `busy` says. */
  async function run(count: number, everyMs: number, busy: (step: number) => number) {
    const pace = createPacer();
    const startedAt = performance.now();
    const times: number[] = [];
    for (let step = 0; step < count; step++) {
      const waited = pace(everyMs);
      await vi.runAllTimersAsync();
      await waited;
      times.push(performance.now() - startedAt);
      vi.advanceTimersByTime(busy(step));
    }
    return times;
  }

  it('counts what a step takes as part of the wait for the next one', async () => {
    expect(await run(4, 20, () => 15)).toEqual([20, 40, 60, 80]);
  });

  it('catches up after a step that took longer than its slot', async () => {
    expect(await run(5, 20, (step) => (step === 0 ? 50 : 0))).toEqual([20, 70, 70, 80, 100]);
  });

  it('does not rush through what a long stall held up', async () => {
    const times = await run(6, 100, (step) => (step === 0 ? 5000 : 0));
    // 50ms of the five seconds is made up for, and then the rhythm is back.
    expect(times).toEqual([100, 5100, 5150, 5250, 5350, 5450]);
  });
});
