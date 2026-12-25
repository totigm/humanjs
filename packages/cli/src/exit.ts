/**
 * Ending early without leaving anything behind.
 *
 * Node runs its `exit` handlers for `process.exit()`, and not when a signal
 * ends the process. So a signal is turned into an exit, and whatever has to be
 * undone is undone in one of those handlers. Playwright's own handler is one of
 * them: it kills the browser and deletes its profile.
 *
 * Exiting at once is also what keeps it quiet. The alternative, letting the
 * browser close under a flow that is still running, ends every Ctrl-C with a
 * stack trace about a page that was closed. The exception is what would stay
 * open after this process: {@link closeBeforeExit}.
 */

/** The longest that {@link closeBeforeExit} may take. */
const CLOSING_MS = 2000;

/**
 * Signals this close together are one press of Ctrl-C. The terminal sends it to
 * every program running in it, and npx passes on the one it got.
 */
const SAME_PRESS_MS = 500;

/** What has to be closed before the process ends, if anything. */
let closeFirst: (() => Promise<unknown>) | null = null;
/** When the signal came that the process is ending for, once it waits for that. */
let leavingSince: number | null = null;

/** 128 plus the number of the signal, which is what a shell reports. */
const EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;

/** Makes Ctrl-C, `kill` and a closed terminal end the process through `exit`. */
export function exitOnSignals(): void {
  for (const [signal, code] of Object.entries(EXIT_CODES)) {
    process.on(signal, () => leave(code));
  }
}

function leave(code: number): void {
  if (leavingSince !== null && performance.now() - leavingSince < SAME_PRESS_MS) return;
  // The second time, nobody wants to wait.
  if (leavingSince !== null || closeFirst === null) process.exit(code);
  leavingSince = performance.now();
  const exit = () => process.exit(code);
  setTimeout(exit, CLOSING_MS);
  closeFirst().then(exit, exit);
}

/**
 * Makes a signal wait for `close`, until the returned function is called. For
 * what does not end with this process, such as a window in a browser that
 * somebody else opened. It gets two seconds, and a second Ctrl-C ends them.
 */
export function closeBeforeExit(close: () => Promise<unknown>): () => void {
  closeFirst = close;
  return () => {
    closeFirst = null;
  };
}

/** Whether a signal is ending the process, so that what fails now fails because of that. */
export function isLeaving(): boolean {
  return leavingSince !== null;
}

/**
 * Never resolves if a signal is ending the process, and otherwise at once.
 * Whoever waits for it before going on does not report what the signal broke.
 */
export async function untilExit(): Promise<void> {
  if (isLeaving()) await new Promise(() => {});
}

/**
 * Runs `undo` if the process ends before the returned function is called. It
 * has to be synchronous: nothing else runs any more by then. The latest one
 * runs first, so what writes a file is stopped before the file is deleted.
 */
export function onEarlyExit(undo: () => void): () => void {
  process.prependOnceListener('exit', undo);
  return () => {
    process.off('exit', undo);
  };
}
