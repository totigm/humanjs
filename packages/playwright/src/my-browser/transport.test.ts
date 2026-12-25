import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { OurTargets, OurWindow } from './transport';

// What a real browser does with this is in the integration tests. Here are the
// moments that one does not produce when it is told to.

interface Sent {
  id: number;
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

/** A socket, and what the browser at its other end says. */
class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  readonly sent: Sent[] = [];

  send(text: string) {
    this.sent.push(JSON.parse(text));
  }

  close() {
    this.readyState = 3;
    this.emit('close');
  }

  says(message: object) {
    this.emit('message', Buffer.from(JSON.stringify(message)));
  }

  attaches(targetId: string, openerId?: string, type = 'page') {
    const targetInfo = { targetId, type, url: '', ...(openerId ? { openerId } : {}) };
    this.says({
      method: 'Target.attachedToTarget',
      params: { sessionId: `session of ${targetId}`, waitingForDebugger: true, targetInfo },
    });
  }

  detaches(targetId: string) {
    this.says({
      method: 'Target.detachedFromTarget',
      params: { sessionId: `session of ${targetId}`, targetId },
    });
  }

  /** Answers the last request of this kind. */
  answers(method: string, answer: { result: object } | { error: { message: string } }) {
    this.says({ id: this.sent.filter((one) => one.method === method).at(-1)?.id, ...answer });
  }

  /** What was done to a target: the requests to its session, and those that name it. */
  doneTo(targetId: string): string[] {
    const session = `session of ${targetId}`;
    return this.sent
      .filter(
        ({ sessionId, params }) =>
          sessionId === session || params?.sessionId === session || params?.targetId === targetId,
      )
      .map(({ method }) => method);
  }
}

const LET_GO = ['Runtime.runIfWaitingForDebugger'];

/** Whether a promise has settled, once everything that was ready to run has. */
async function isOver(promise: Promise<unknown>): Promise<boolean> {
  let isSettled = false;
  void promise.then(() => {
    isSettled = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  return isSettled;
}

let socket: FakeSocket;
let targets: OurTargets;
/** What Playwright hears. */
let heard: { method?: string; id?: number; params?: { targetInfo?: { targetId: string } } }[];
const told = () => heard.map(({ params }) => params?.targetInfo?.targetId).filter(Boolean);

beforeEach(() => {
  socket = new FakeSocket();
  targets = new OurTargets(socket as unknown as WebSocket);
  heard = [];
  targets.onmessage = (message) => heard.push(message);
});

/** Opens a window whose tab has this id. */
async function open(targetId: string): Promise<OurWindow> {
  const window = new OurWindow();
  const opening = targets.open(window);
  socket.attaches(targetId);
  socket.answers('Target.createTarget', { result: { targetId } });
  await opening;
  return window;
}

describe('a tab of the person', () => {
  it('is let go at once, and Playwright hears nothing of it', async () => {
    socket.attaches('theirs');
    expect(socket.doneTo('theirs')).toEqual(LET_GO);
    const sessionId = 'session of theirs';
    socket.says({ sessionId, method: 'Inspector.workerScriptLoaded' });

    // Not before it says that it goes on.
    socket.says({ sessionId, id: socket.sent.at(-1)?.id, result: {} });
    expect(socket.doneTo('theirs')).toEqual([...LET_GO, 'Target.detachFromTarget']);
    socket.detaches('theirs');
    expect(heard).toEqual([]);
  });

  it('waits only until the window that is opening is known', async () => {
    const opening = targets.open(new OurWindow());
    socket.attaches('theirs');
    socket.attaches('ours');
    // These cannot be the window: something opened it, or it is not a tab.
    socket.attaches('link', 'theirs');
    socket.attaches('worker', undefined, 'service_worker');
    expect(socket.doneTo('link')).toEqual(LET_GO);
    expect(socket.doneTo('worker')).toEqual(LET_GO);
    expect(socket.doneTo('theirs')).toEqual([]);

    socket.answers('Target.createTarget', { result: { targetId: 'ours' } });
    await opening;
    expect(socket.doneTo('theirs')).toEqual(LET_GO);
    expect(told()).toEqual(['ours']);
  });

  it('waits no longer when the window cannot be opened', async () => {
    const opening = targets.open(new OurWindow());
    socket.attaches('theirs');
    socket.answers('Target.createTarget', { error: { message: 'made up' } });

    await expect(opening).rejects.toThrow('made up');
    expect(socket.doneTo('theirs')).toEqual(LET_GO);
  });

  it('may close while it waits', async () => {
    const opening = targets.open(new OurWindow());
    socket.attaches('theirs');
    socket.detaches('theirs');
    socket.answers('Target.createTarget', { result: { targetId: 'ours' } });
    await opening;
    expect(socket.doneTo('theirs')).toEqual([]);
    expect(heard).toEqual([]);
  });
});

describe('a tab of ours', () => {
  it('goes on drawing while it is covered', async () => {
    await open('ours');
    expect(told()).toEqual(['ours']);
    expect(socket.doneTo('ours')).toEqual(['Emulation.setFocusEmulationEnabled']);
  });

  it('is also one that a closed tab of ours opened', async () => {
    const window = await open('ours');
    socket.attaches('popup', 'ours');
    socket.detaches('popup');
    socket.attaches('next', 'popup');

    expect(told()).toEqual(['ours', 'popup', 'next']);
    expect([...window.tabs.values()]).toEqual(['ours', 'next']);
  });

  it('is closed with its window, also when it opens while that closes', async () => {
    const window = await open('ours');
    await open('other');
    const closing = targets.closeWindow(window);
    socket.attaches('late', 'ours');
    socket.detaches('ours');
    expect(socket.doneTo('late')).toContain('Target.closeTarget');
    expect(await isOver(closing)).toBe(false);

    socket.detaches('late');
    await closing;
    expect(socket.doneTo('other')).not.toContain('Target.closeTarget');
  });

  it('is closed as soon as it is there when it was told to before', async () => {
    const window = new OurWindow();
    const opening = targets.open(window);
    const closing = targets.closeWindow(window);
    socket.attaches('ours');
    socket.answers('Target.createTarget', { result: { targetId: 'ours' } });
    await opening;
    expect(socket.doneTo('ours')).toContain('Target.closeTarget');
    expect(await isOver(closing)).toBe(false);

    socket.detaches('ours');
    await closing;
  });

  it('is closed also when the browser gave its id and never told about it', async () => {
    const window = new OurWindow();
    const opening = targets.open(window);
    socket.answers('Target.createTarget', { result: { targetId: 'silent' } });
    await opening;
    await targets.closeWindow(window);
    expect(socket.doneTo('silent')).toEqual(['Target.closeTarget']);
  });

  it('is what Playwright opens too, in a window of its own', async () => {
    const params = { url: 'about:blank', browserContextId: 'one' };
    targets.send({ id: 7, method: 'Target.createTarget', params });
    expect(socket.sent.at(-1)?.params).toEqual({ ...params, newWindow: true });
    socket.attaches('ours');
    socket.answers('Target.createTarget', { result: { targetId: 'ours' } });

    // First the page and then the answer, or Playwright does not find it.
    await expect.poll(() => heard.at(-1)).toEqual({ id: 7, result: { targetId: 'ours' } });
    expect(told()).toEqual(['ours']);
  });
});

describe('what Playwright sends', () => {
  it('makes no service worker wait for us', () => {
    const params = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
    targets.send({ id: 1, method: 'Target.setAutoAttach', params });
    expect(socket.sent.at(-1)).toEqual({
      id: 1,
      method: 'Target.setAutoAttach',
      params: { ...params, filter: [{ type: 'page' }] },
    });

    // A tab of ours finds those of its site too, which the person's tabs share.
    targets.send({ id: 2, method: 'Target.setAutoAttach', params, sessionId: 'session of ours' });
    expect(socket.sent.at(-1)).toMatchObject({
      sessionId: 'session of ours',
      params: {
        ...params,
        filter: expect.arrayContaining([{ type: 'service_worker', exclude: true }, {}]),
      },
    });
  });

  it('keeps what a script chose for a session of its own, and nowhere else', () => {
    const params = { autoAttach: true, waitForDebuggerOnStart: false, filter: [{ type: 'tab' }] };
    targets.send({ id: 1, method: 'Target.setAutoAttach', params, sessionId: 'their own' });
    expect(socket.sent.at(-1)?.params).toEqual(params);

    // This is where Playwright finds its pages.
    targets.send({ id: 2, method: 'Target.setAutoAttach', params });
    expect(socket.sent.at(-1)?.params).toEqual({ ...params, filter: [{ type: 'page' }] });
  });

  it('gets its own answers, and not those to our requests', async () => {
    await open('ours');
    targets.send({ id: 1, method: 'Browser.getVersion' });
    expect(socket.sent.at(-1)).toEqual({ id: 1, method: 'Browser.getVersion' });
    heard = [];

    for (const { id } of socket.sent) socket.says({ id, result: {} });
    expect(heard).toEqual([{ id: 1, result: {} }]);
  });
});

describe('leaving', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('closes every window first, and opens no other meanwhile', async () => {
    await open('ours');
    await open('other');
    const leaving = targets.close();
    expect(targets.close()).toBe(leaving); // Playwright and we can both ask for it.
    const requests = socket.sent.length;
    await expect(targets.open(new OurWindow())).rejects.toThrow('The connection is closing.');
    await isOver(leaving);
    for (const id of ['ours', 'other']) expect(socket.doneTo(id)).toContain('Target.closeTarget');
    expect(socket.sent.slice(requests).map(({ method }) => method)).not.toContain(
      'Target.createTarget',
    );

    socket.detaches('ours');
    expect(await isOver(leaving)).toBe(false);
    expect(targets.isOpen).toBe(true);
    socket.detaches('other');
    await leaving;
    expect(targets.isOpen).toBe(false);
  });

  it('waits ten seconds for a browser that does not answer, and no more', async () => {
    await open('ours');
    void targets.open(new OurWindow()).catch(() => undefined); // It never says which one it is.
    vi.useFakeTimers();
    const leaving = targets.close();
    await vi.advanceTimersByTimeAsync(9900);
    expect(targets.isOpen).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    await leaving;
    expect(targets.isOpen).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is over at once when the connection is lost meanwhile', async () => {
    await open('ours');
    void targets.open(new OurWindow()).catch(() => undefined);
    const leaving = targets.close();
    socket.close();
    expect(await isOver(leaving)).toBe(true);
  });
});

describe('when the connection ends', () => {
  it('answers whoever waits', async () => {
    const window = await open('ours');
    const closing = targets.closeWindow(window);
    const opening = targets.open(new OurWindow());
    let isTold = false;
    targets.onclose = () => {
      isTold = true;
    };
    socket.close();

    await closing;
    await expect(opening).rejects.toThrow('The connection is closed.');
    await expect(targets.open(new OurWindow())).rejects.toThrow('The connection is closed.');
    expect(isTold).toBe(true);
    await targets.close();
  });

  it('tells Playwright also when that was before it listened', async () => {
    socket.close();
    const isTold = new Promise<void>((resolve) => {
      targets.onclose = resolve;
    });
    targets.send({ id: 1, method: 'Browser.getVersion' });
    await isTold;
  });

  it('ends it at once when what is there is not a browser', async () => {
    await open('ours');
    socket.emit('message', Buffer.from('hello'));
    expect(targets.isOpen).toBe(false);
    await targets.close();
  });
});
