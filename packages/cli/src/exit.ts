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
 * stack trace about a page that was closed.
 */

/** 128 plus the number of the signal, which is what a shell reports. */
const EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;

/** Makes Ctrl-C, `kill` and a closed terminal end the process through `exit`. */
export function exitOnSignals(): void {
  for (const [signal, code] of Object.entries(EXIT_CODES)) {
    process.on(signal, () => process.exit(code));
  }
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
