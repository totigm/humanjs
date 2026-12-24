import { describe, expect, it } from 'vitest';
import { ActionQueue } from './action-queue';

/** A task that finishes when told to. */
function controlled<T>(value: T) {
  let finish!: () => void;
  let started = false;
  const task = () => {
    started = true;
    return new Promise<T>((resolve) => {
      finish = () => resolve(value);
    });
  };
  return { task, finish: () => finish(), isStarted: () => started };
}

/** Lets every pending promise callback run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('ActionQueue', () => {
  it('starts a call only when the one before has finished', async () => {
    const queue = new ActionQueue();
    const first = controlled('a');
    const second = controlled('b');
    const results = Promise.all([queue.run(first.task), queue.run(second.task)]);
    await settle();
    expect(first.isStarted()).toBe(true);
    expect(second.isStarted()).toBe(false);
    first.finish();
    await settle();
    expect(second.isStarted()).toBe(true);
    second.finish();
    expect(await results).toEqual(['a', 'b']);
  });

  it('goes on after a call that failed', async () => {
    const queue = new ActionQueue();
    const failed = queue.run(async () => {
      throw new Error('no');
    });
    const next = queue.run(async () => 'fine');
    await expect(failed).rejects.toThrow('no');
    expect(await next).toBe('fine');
  });

  it('fails the running call and the waiting ones when cancelled', async () => {
    const queue = new ActionQueue();
    const stuck = queue.run(() => new Promise<never>(() => {}));
    const waiting = controlled('never starts');
    const behind = queue.run(waiting.task);
    await settle();
    queue.cancel(new Error('closed'));
    await expect(stuck).rejects.toThrow('closed');
    await expect(behind).rejects.toThrow('closed');
    await expect(queue.run(async () => 'late')).rejects.toThrow('closed');
    expect(waiting.isStarted()).toBe(false);
  });

  it('lets an uninterrupted call that has started finish with its own result', async () => {
    const queue = new ActionQueue();
    const saving = controlled('saved');
    const result = queue.run(saving.task, { uninterrupted: true });
    await settle();
    queue.cancel(new Error('closed'));
    saving.finish();
    expect(await result).toBe('saved');
  });

  it('knows when nothing is left to do', async () => {
    const queue = new ActionQueue();
    expect(queue.idle).toBe(true);
    const only = controlled(null);
    const result = queue.run(only.task);
    expect(queue.idle).toBe(false);
    await settle();
    only.finish();
    await result;
    await settle();
    expect(queue.idle).toBe(true);
  });
});
