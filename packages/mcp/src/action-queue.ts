/**
 * Calls this close to one another were sent in one turn. An agent that has
 * read an answer, or given up on one, takes longer than this to act on it.
 */
const SAME_TURN_MS = 1000;

/**
 * Runs one session's calls in the order they arrived, one at a time.
 *
 * The server tells agents to send a known sequence of steps in a single
 * turn, and the MCP SDK starts every request as it comes in, without
 * waiting for the one before. There is one cursor per session, so two
 * actions running at once interleave their movement, and a "stop recording"
 * can overtake the clicks it was meant to capture.
 *
 * {@link cancel} is the way out: closing a session must work precisely when
 * one of its actions is stuck. {@link sentTogether} tells that apart from a
 * close that is simply the last step of a sequence, which waits its turn.
 */
export class ActionQueue {
  #tail: Promise<unknown> = Promise.resolve();
  #waiting = 0;
  #lastArrival = Number.NEGATIVE_INFINITY;
  #arrivedAt = Number.NEGATIVE_INFINITY;
  /** Whether every unfinished call arrived in one turn. */
  #oneTurn = true;
  #cancelled: Error | null = null;
  /** Rejects the call that is running now. Null when it must not be cut short. */
  #interrupt: ((reason: Error) => void) | null = null;

  /** Why this queue takes no more calls, or null while it does. */
  get cancelled(): Error | null {
    return this.#cancelled;
  }

  /** True when nothing is running or waiting. */
  get idle(): boolean {
    return this.#waiting === 0;
  }

  /**
   * When the call that is running now was sent, on the clock of
   * `performance.now()`. It may have waited behind others since.
   */
  get arrivedAt(): number {
    return this.#arrivedAt;
  }

  /**
   * True when a call that arrived now would belong to the same turn as every
   * unfinished one. Whoever sent it has not seen any of them take too long.
   */
  get sentTogether(): boolean {
    return !this.idle && this.#oneTurn && this.#followsLast(performance.now());
  }

  #followsLast(now: number): boolean {
    return now - this.#lastArrival < SAME_TURN_MS;
  }

  /**
   * Adds a call to the end of the line. With `uninterrupted`, a call that
   * has already started settles with its own result even after
   * {@link cancel}: used for work that no longer needs the session, such as
   * writing a finished recording to disk.
   */
  run<T>(task: () => Promise<T>, options: { uninterrupted?: boolean } = {}): Promise<T> {
    const now = performance.now();
    this.#oneTurn = this.idle || (this.#oneTurn && this.#followsLast(now));
    this.#lastArrival = now;
    this.#waiting += 1;
    const turn = this.#tail.then(() => {
      this.#arrivedAt = now;
      return this.#start(task, options.uninterrupted ?? false);
    });
    const settled = () => {
      this.#waiting -= 1;
    };
    this.#tail = turn.then(settled, settled);
    return turn;
  }

  /** Fails the running call and everything behind it with `reason`. */
  cancel(reason: Error): void {
    this.#cancelled ??= reason;
    this.#interrupt?.(reason);
  }

  #start<T>(task: () => Promise<T>, uninterrupted: boolean): Promise<T> {
    if (this.#cancelled) return Promise.reject(this.#cancelled);
    return new Promise<T>((resolve, reject) => {
      this.#interrupt = uninterrupted ? null : reject;
      task()
        .then(resolve, reject)
        .finally(() => {
          this.#interrupt = null;
        });
    });
  }
}
