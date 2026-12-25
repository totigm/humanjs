import type { MyBrowser, MyBrowserOptions } from '@humanjs/playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MyBrowserConnection } from './my-browser';

const connectToMyBrowser = vi.hoisted(() => vi.fn());
vi.mock('@humanjs/playwright', async (original) => ({
  ...(await original<typeof import('@humanjs/playwright')>()),
  connectToMyBrowser,
}));

/** One time that the person was asked to let us in. The test answers for them. */
interface Request {
  readonly options: MyBrowserOptions;
  allow(): void;
  refuse(reason: string): void;
  /** What they allowed. */
  readonly mine: MyBrowser;
}
let requests: Request[];

beforeEach(() => {
  vi.useFakeTimers();
  requests = [];
  connectToMyBrowser.mockImplementation(
    (options: MyBrowserOptions) =>
      new Promise((resolve, reject) => {
        const mine = browserOfThePerson();
        const refuse = (reason: string) => reject(new Error(reason));
        requests.push({ options, mine, allow: () => resolve(mine), refuse });
      }),
  );
});
afterEach(() => {
  vi.useRealTimers();
});

function browserOfThePerson(): MyBrowser {
  let isConnected = true;
  return {
    name: 'Dia',
    browser: { isConnected: () => isConnected } as MyBrowser['browser'],
    openWindow: vi.fn(async () => ({ page: {} as never, close: async () => {} })),
    disconnect: vi.fn(async () => {
      isConnected = false;
    }),
  };
}

const call = (cancelled: Error | null = null) => ({ arrivedAt: performance.now(), cancelled });

/** Lets what was started get as far as it can without the person or the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);

/** What a call that failed says, and how long it took. */
async function failure(opening: Promise<unknown>): Promise<{ message: string; seconds: number }> {
  const start = performance.now();
  const message = await opening.then(
    () => 'it did not fail',
    (error: Error) => error.message,
  );
  return { message, seconds: (performance.now() - start) / 1000 };
}

/** What the agent is told besides the reason, when the user did not let us in. */
const DO_NOT_CALL =
  'Only the user can do this, so tell them, and do not call again until they say so.';

const TICK = 'In Dia, open  chrome://inspect/#remote-debugging  and tick the checkbox.';
const ALLOW = 'Dia is asking for permission: choose Allow.';

describe('waiting for the person', () => {
  it('ends after 20 seconds with what they have to do now', async () => {
    const connection = new MyBrowserConnection({ mode: 'mine', browser: 'dia' });
    const first = failure(connection.openWindow(call()));
    await settle();
    expect(requests[0]?.options).toMatchObject({ browser: 'dia' });
    requests[0]?.options.onWaiting?.(TICK);
    await vi.advanceTimersByTimeAsync(10_000);
    requests[0]?.options.onWaiting?.(ALLOW);
    await vi.advanceTimersByTimeAsync(10_000);

    const { message, seconds } = await first;
    expect(seconds).toBe(20);
    expect(message).toContain(ALLOW);
    expect(message).not.toContain(TICK);
    expect(message).toContain('the next call goes on waiting');
    expect(connection.status).toEqual({ name: null, waitingFor: ALLOW });
  });

  it('goes on behind the call, and the next one uses what came of it', async () => {
    const connection = new MyBrowserConnection({ mode: 'mine' });
    const first = failure(connection.openWindow(call()));
    await vi.advanceTimersByTimeAsync(20_000);
    await first;

    const next = connection.openWindow(call());
    await vi.advanceTimersByTimeAsync(5000);
    requests[0]?.allow();
    await next;
    await connection.openWindow(call());
    expect(requests).toHaveLength(1);
    expect(connection.status).toEqual({ name: 'Dia', waitingFor: null });
  });

  it('says something also when the browser asked for nothing yet', async () => {
    const connection = new MyBrowserConnection({ mode: 'cdp', cdpUrl: 'http://127.0.0.1:9' });
    const first = failure(connection.openWindow(call()));
    await settle();
    expect(requests[0]?.options).toMatchObject({ cdpUrl: 'http://127.0.0.1:9' });
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await first).message).toContain('has not answered yet');
  });

  it('ends at once for all the calls that were sent together', async () => {
    const connection = new MyBrowserConnection({ mode: 'mine' });
    const sentTogether = [call(), call(), call()];
    // As in the queue of a session, where each one starts when the last has ended.
    const all = (async () => {
      const taken: number[] = [];
      for (const each of sentTogether) {
        taken.push((await failure(connection.openWindow(each))).seconds);
      }
      return taken;
    })();
    await vi.advanceTimersByTimeAsync(21_000);
    const [first, ...rest] = await all;
    expect(first).toBe(20);
    for (const seconds of rest) expect(seconds).toBeLessThan(0.1);
  });
});

describe('a person who does not let us in', () => {
  it('is not asked again by a call that was sent before', async () => {
    const connection = new MyBrowserConnection({ mode: 'mine' });
    const sentTogether = [call(), call()];
    const first = failure(connection.openWindow(sentTogether[0] as ReturnType<typeof call>));
    await vi.advanceTimersByTimeAsync(3000);
    requests[0]?.refuse('Dia did not let HumanJS connect.');
    const message = `Dia did not let HumanJS connect.\n${DO_NOT_CALL}`;
    expect((await first).message).toBe(message);
    const second = connection.openWindow(sentTogether[1] as ReturnType<typeof call>);
    expect((await failure(second)).message).toBe(message);
    expect(requests).toHaveLength(1);
  });

  it('is asked again by the next call, also when no call was waiting for the answer', async () => {
    const connection = new MyBrowserConnection({ mode: 'mine' });
    const first = failure(connection.openWindow(call()));
    await vi.advanceTimersByTimeAsync(20_000);
    await first;
    requests[0]?.refuse('Dia did not start accepting connections.');
    await vi.advanceTimersByTimeAsync(1000);
    expect(connection.status).toEqual({ name: null, waitingFor: null });

    const next = connection.openWindow(call());
    await settle();
    requests[1]?.allow();
    await next;
    expect(requests).toHaveLength(2);
  });
});

describe('leaving while the person is still deciding', () => {
  it('disconnects as soon as they allow it, and opens nothing', async () => {
    const connection = new MyBrowserConnection({ mode: 'mine' });
    const cutOff = { ...call(), cancelled: null as Error | null };
    const waiting = failure(connection.openWindow(cutOff));
    await settle();
    cutOff.cancelled = new Error('Session "default" was closed before this call finished.');
    await connection.disconnect();
    requests[0]?.allow();
    await waiting;
    expect(requests[0]?.mine.disconnect).toHaveBeenCalledTimes(1);
    expect(requests[0]?.mine.openWindow).not.toHaveBeenCalled();
    expect(connection.isConnected).toBe(false);
  });

  it('does not make them decide twice when somebody calls again before that', async () => {
    const connection = new MyBrowserConnection({ mode: 'mine' });
    const cutOff = call(new Error('Session "default" was closed before this call finished.'));
    const waiting = failure(connection.openWindow(cutOff));
    await settle();
    await connection.disconnect();
    const next = connection.openWindow(call());
    requests[0]?.allow();
    await Promise.all([waiting, next]);
    expect(requests).toHaveLength(1);
    // One window: the call that was cut off has no use for another.
    expect(requests[0]?.mine.openWindow).toHaveBeenCalledTimes(1);
    expect(requests[0]?.mine.disconnect).not.toHaveBeenCalled();
  });

  it('tells a call that nobody cut off what to do instead', async () => {
    const connection = new MyBrowserConnection({ mode: 'mine' });
    const allowed = failure(connection.openWindow(call()));
    await settle();
    await connection.disconnect(); // As when the agent switches to a saved profile.
    requests[0]?.allow();
    const { message } = await allowed;
    expect(message).toMatch(/^HumanJS stopped waiting for the user's own browser.*Call again/);

    const undecided = failure(connection.openWindow(call()));
    await settle();
    await connection.disconnect();
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await undecided).message).toBe(message);
  });
});

describe('a browser that takes long to let us leave', () => {
  /** Connected, and stuck on the way out until `left` is called. */
  async function leaving() {
    const connection = new MyBrowserConnection({ mode: 'mine' });
    const opening = connection.openWindow(call());
    await settle();
    const { mine, allow } = requests[0] as Request;
    allow();
    await opening;
    let left!: () => void;
    const leave = vi.mocked(mine.disconnect).getMockImplementation();
    vi.mocked(mine.disconnect).mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        left = resolve;
      });
      await leave?.();
    });
    const first = connection.disconnect();
    return { connection, first, left: () => left() };
  }

  it('holds up everybody who leaves, not only the first', async () => {
    const { connection, first, left } = await leaving();
    let isSecondDone = false;
    const second = connection.disconnect().then(() => {
      isSecondDone = true;
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(isSecondDone).toBe(false);
    left();
    await Promise.all([first, second]);
  });

  it('is not connected to again before that', async () => {
    const { connection, left } = await leaving();
    const next = connection.openWindow(call());
    await vi.advanceTimersByTimeAsync(5000);
    expect(requests).toHaveLength(1);
    left();
    await settle();
    expect(requests).toHaveLength(2);
    requests[1]?.allow();
    await next;
    expect(connection.isConnected).toBe(true);
  });

  it('counts in the 20 seconds of a call', async () => {
    const { connection } = await leaving();
    const next = failure(connection.openWindow(call()));
    await vi.advanceTimersByTimeAsync(20_000);
    const { message, seconds } = await next;
    expect(seconds).toBe(20);
    expect(message).toContain('has not answered yet');
  });

  it('is not asked for anything by a call that has left as well by then', async () => {
    const { connection, left } = await leaving();
    const next = failure(connection.openWindow(call()));
    const second = connection.disconnect();
    left();
    await Promise.all([next, second]);
    expect(requests).toHaveLength(1);
    // And the way in is free for whoever comes later.
    const last = connection.openWindow(call());
    await settle();
    requests[1]?.allow();
    await last;
  });
});

it('connects again after the browser has quit, or after disconnecting', async () => {
  const connection = new MyBrowserConnection({ mode: 'mine' });
  const open = async () => {
    const opening = connection.openWindow(call());
    await settle();
    requests.at(-1)?.allow();
    await opening;
  };
  await open();
  await requests[0]?.mine.disconnect(); // As when it quits: we did not ask for it.
  expect(connection.isConnected).toBe(false);
  await open();
  await connection.disconnect();
  await open();
  expect(requests).toHaveLength(3);
});

it('says that the next call connects again when the browser quits while a window opens', async () => {
  const connection = new MyBrowserConnection({ mode: 'mine' });
  const opening = failure(connection.openWindow(call()));
  await settle();
  const { mine } = requests[0] as Request;
  vi.mocked(mine.openWindow).mockImplementation(async () => {
    await mine.disconnect();
    throw new Error('HumanJS is no longer connected to Dia. Connect again to open a window.');
  });
  requests[0]?.allow();
  expect((await opening).message).toBe(
    'HumanJS lost the connection to Dia: it was closed, or it ended the connection. The next call connects again.',
  );
});
