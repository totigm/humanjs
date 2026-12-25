import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTurns, turnsOf } from './turns';

/** A page that says where it is, and is asked to say when it has left. */
function makePage(
  leaves: () => Promise<void> = async () => undefined,
  position: () => number = () => 0,
): Page {
  return {
    evaluate: vi.fn(async (_question: unknown, from?: unknown) =>
      from === undefined ? { x: 0, y: position() } : leaves(),
    ),
  } as unknown as Page;
}

const after = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const never = () => new Promise<never>(() => {});

describe('taking turns', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Keeps when each thing started and ended, in milliseconds from now. */
  function makeLog() {
    const startedAt = performance.now();
    const entries: [string, number][] = [];
    return {
      entries,
      note: (what: string) => entries.push([what, Math.round(performance.now() - startedAt)]),
    };
  }

  it('is only for a page that is being captured', () => {
    const page = makePage();
    expect(turnsOf(page)).toBeUndefined();
    const turns = startTurns(page);
    expect(turnsOf(page)).toBe(turns);
    expect(turnsOf(makePage())).toBeUndefined();
    turns.end();
    expect(turnsOf(page)).toBeUndefined();
  });

  it('has a step wait only while it could spoil the picture', async () => {
    const page = makePage(() => after(17));
    let areNeeded = false;
    const turns = startTurns(page, () => areNeeded);
    const { note, entries } = makeLog();
    const step = () => turns.step(async () => true);
    void turns.picture(() => after(40));

    await Promise.all([step().then(() => note('step')), vi.advanceTimersByTimeAsync(0)]);
    expect(page.evaluate).toHaveBeenCalledTimes(1);
    areNeeded = true;
    await Promise.all([step().then(() => note('step in turn')), vi.advanceTimersByTimeAsync(100)]);

    expect(entries).toEqual([
      ['step', 0],
      ['step in turn', 57],
    ]);
  });

  it('holds a step back while a picture is taken', async () => {
    const turns = startTurns(makePage());
    const { note, entries } = makeLog();
    const picture = turns.picture(async () => {
      await after(40);
      note('picture taken');
      return 'picture';
    });
    const step = turns.step(async () => {
      note('step');
      return true;
    });
    await vi.runAllTimersAsync();
    await step;
    expect(await picture).toBe('picture');
    expect(entries).toEqual([
      ['picture taken', 40],
      ['step', 40],
    ]);
  });

  it('holds a picture back until the step has reached the screen', async () => {
    const turns = startTurns(makePage(() => after(17)));
    const { note, entries } = makeLog();
    const step = turns.step(async () => {
      await after(10);
      note('sent');
      return true;
    });
    const picture = turns.picture(async () => note('picture'));
    await vi.runAllTimersAsync();
    await Promise.all([step, picture]);
    expect(entries).toEqual([
      ['sent', 10],
      ['picture', 27],
    ]);
  });

  it('does not wait for a step that moved nothing', async () => {
    const turns = startTurns(makePage(never));
    const { note, entries } = makeLog();
    void turns.step(async () => false);
    void turns.picture(async () => note('picture'));
    await vi.runAllTimersAsync();
    expect(entries).toEqual([['picture', 0]]);
  });

  it('lets a step that waited go before the next picture', async () => {
    const turns = startTurns(makePage());
    const { note, entries } = makeLog();
    const pictures = (async () => {
      for (const name of ['first picture', 'second picture']) {
        await turns.picture(async () => {
          note(name);
          await after(30);
        });
      }
    })();
    const step = after(10).then(() =>
      turns.step(async () => {
        note('step');
        return true;
      }),
    );
    await vi.runAllTimersAsync();
    await Promise.all([pictures, step]);
    expect(entries).toEqual([
      ['first picture', 0],
      ['step', 30],
      ['second picture', 30],
    ]);
  });

  it('waits only so long for a picture that never comes back, and only once', async () => {
    const turns = startTurns(makePage());
    const { note, entries } = makeLog();
    void turns.picture(never);
    const steps = (async () => {
      for (const name of ['first step', 'second step']) {
        await turns.step(async () => {
          note(name);
          return true;
        });
      }
    })();
    await vi.runAllTimersAsync();
    await steps;
    expect(entries).toEqual([
      ['first step', 250],
      ['second step', 250],
    ]);
  });

  it('gives a picture more time where pictures take longer, up to a point', async () => {
    const turns = startTurns(makePage());
    const { note, entries } = makeLog();
    /** Takes a picture with a step waiting for it. */
    const takeWithStep = async (name: string, picture: () => Promise<void>) => {
      void turns.picture(() => picture().then(() => note(name)));
      const step = turns.step(async () => {
        note('step');
        return true;
      });
      await vi.runAllTimersAsync();
      await step;
    };
    const slow = turns.picture(() => after(400));
    await vi.runAllTimersAsync();
    await slow;
    await takeWithStep('slower picture', () => after(800));
    await takeWithStep('lost picture', never);
    expect(entries).toEqual([
      ['slower picture', 1200],
      ['step', 1200],
      ['step', 2700],
    ]);
  });

  it('waits only so long for a step to reach the screen', async () => {
    const turns = startTurns(makePage(never));
    const { note, entries } = makeLog();
    const step = turns.step(async () => true).then(() => note('step over'));
    void turns.picture(async () => note('picture'));
    await vi.runAllTimersAsync();
    await step;
    expect(entries.map(([, at]) => at)).toEqual([100, 100]);
  });

  describe('a page that moves without taking turns', () => {
    /**
     * Takes a picture of a page for each entry, which says how often it moves
     * during it: once is a jump, and always is a page on its way. A picture
     * takes 30 ms. Returns how often each was taken.
     */
    async function shoot(...moves: (0 | 1 | 'always')[]): Promise<number[]> {
      let position = 0;
      const turns = startTurns(makePage(undefined, () => position));
      const takes: number[] = [];
      for (const move of moves) {
        let times = 0;
        const picture = turns.picture(async () => {
          times += 1;
          if (move === 'always' || times <= move) position += 100;
          await after(30);
        });
        await vi.runAllTimersAsync();
        await picture;
        takes.push(times);
      }
      return takes;
    }

    it('has its picture taken again when it jumped, however soon after the last time', async () => {
      expect(await shoot(0, 1, 0, 0, 0)).toEqual([1, 2, 1, 1, 1]);
      expect(await shoot(1, 1, 0, 1, 0, 0, 1)).toEqual([2, 2, 1, 2, 1, 1, 2]);
    });

    it('has it taken once when it keeps moving, until it stops', async () => {
      expect(await shoot('always', 'always', 'always')).toEqual([2, 1, 1]);
      // As under a wheel that turns less often than there are pictures.
      expect(await shoot('always', 0, 1, 0, 0, 1, 0)).toEqual([2, 1, 1, 1, 1, 1, 1]);
      expect(await shoot('always', 0, 0, 0, 0, 1)).toEqual([2, 1, 1, 1, 1, 2]);
    });

    it('keeps the first picture when there is no other to be had', async () => {
      let y = 0;
      const turns = startTurns(makePage(undefined, () => y++));
      const take = vi.fn(() => Promise.reject(new Error('Unable to capture screenshot')));
      take.mockImplementationOnce(() => Promise.resolve('first') as Promise<never>);
      expect(await turns.picture<string>(take)).toBe('first');
      expect(take).toHaveBeenCalledTimes(2);
    });
  });

  it('goes on after a picture or a step that failed', async () => {
    const turns = startTurns(makePage());
    await expect(turns.picture(() => Promise.reject(new Error('no picture')))).rejects.toThrow(
      'no picture',
    );
    await expect(turns.step(() => Promise.reject(new Error('no step')))).rejects.toThrow('no step');
    const { note, entries } = makeLog();
    await turns.picture(async () => note('picture'));
    expect(entries).toEqual([['picture', 0]]);
  });

  it('does not mind a page that is being left', async () => {
    const page = makePage();
    vi.mocked(page.evaluate).mockRejectedValue(new Error('Execution context was destroyed'));
    const turns = startTurns(page);
    await turns.step(async () => true);
    vi.mocked(page.evaluate)
      .mockResolvedValueOnce({ x: 0, y: 0 })
      .mockRejectedValue(new Error('Execution context was destroyed'));
    await turns.step(async () => true);
  });
});
