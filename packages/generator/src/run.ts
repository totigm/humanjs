import { resolve } from 'node:path';
import { recordReplay, replayTimeline, timelineSecrets } from '@humanjs/playwright';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { attachCapture } from './capture/attach';
import { openInBrowser } from './open-browser';
import type { ServerMessage } from './protocol';
import { createDashboardServer } from './server';
import { Session } from './session';

export interface OpenOptions {
  /** Runs the browser without a window. For tests; recording needs one. */
  readonly headless?: boolean;
  /** Where exports are written. Defaults to the working directory. */
  readonly outputDir?: string;
  /** The bundled in-page recorder, when it is not the one next to this file. */
  readonly recorderPath?: string;
  /** Called once, when the last recorded page is gone. */
  readonly onRecordingClosed?: () => void;
}

export interface OpenSession {
  /** The dashboard link, token included. */
  readonly url: string;
  /** The one to hand to another program. It leads to the dashboard once. */
  readonly singleUseUrl: string;
  /** The page being recorded. */
  readonly page: Page;
  close(): Promise<void>;
}

/**
 * Open a recording session: the local dashboard server, and a browser whose
 * interactions are captured into an editable timeline. The dashboard curates it
 * (delete / reorder / relabel / edit / pick selectors / add assertions / mark
 * secrets / switch personality) with a live code preview, replays it, and
 * exports it.
 *
 * The session outlives the recording window. Closing the window is how people
 * say "done recording", and what they recorded exists only here until they
 * export it.
 */
export async function openSession(
  targetUrl: string,
  options: OpenOptions = {},
): Promise<OpenSession> {
  const outputDir = options.outputDir ?? process.cwd();
  const server = await createDashboardServer();
  let replayController: AbortController | null = null;
  const session = new Session({
    targetUrl,
    server,
    outputDir,
    replay: () => void runReplay(),
    cancelReplay: () => replayController?.abort(),
    exportVideo: (format) => void exportVideo(format),
  });
  const store = session.runnable;

  // Signals are ours: Playwright's own handlers would close the browser and
  // exit before the session is done closing.
  const launch = (): Promise<Browser> =>
    chromium.launch({
      headless: options.headless ?? false,
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    });
  let currentBrowser: Browser | undefined;
  // Where closing the last window ends the browser, replaying needs a new one.
  const liveBrowser = async (): Promise<Browser> => {
    if (!currentBrowser?.isConnected()) currentBrowser = await launch();
    return currentBrowser;
  };

  // Replay the curated timeline in a fresh, capture-free window (so it can't
  // re-record itself), streaming per-step results to the dashboard. Stops at
  // the first failure; cancellable; the window is always closed afterwards.
  // The dashboard hears that it is over last, when the next run can start.
  const runReplay = async (): Promise<void> => {
    if (session.activity) return; // one window at a time
    // A copy: editing goes on during a run, and a badge belongs to the step
    // that was at that position when it started.
    const steps = [...store.list()];
    if (steps.length === 0) return;
    session.activity = 'replay';
    const stepId = (index: number): string | undefined => steps[index]?.id;
    const controller = new AbortController();
    replayController = controller;
    server.broadcast({ type: 'replayStarted' });
    const startedAt = Date.now();
    // Created inside the try so a newContext/newPage failure still resets state
    // and broadcasts a `replayDone` — otherwise Run would stay disabled and the
    // dashboard would be stuck "running".
    let context: BrowserContext | undefined;
    let done: ServerMessage;
    try {
      const browser = await liveBrowser();
      context = await browser.newContext({ viewport: null });
      const page = await context.newPage();
      const result = await replayTimeline(page, steps, {
        personality: session.personality,
        // The person at the dashboard marked them.
        secrets: timelineSecrets(steps),
        signal: controller.signal,
        onStep: ({ index, status, error, reason }) => {
          const id = stepId(index);
          if (!id) return;
          server.broadcast({
            type: 'replayStep',
            id,
            status,
            ...(error ? { error } : {}),
            ...(reason ? { reason } : {}),
          });
        },
      });
      const failedStepId =
        result.failedIndex === undefined ? undefined : stepId(result.failedIndex);
      done = {
        type: 'replayDone',
        status: result.status,
        skipped: result.skipped,
        durationMs: result.durationMs,
        ...(failedStepId ? { failedStepId } : {}),
      };
    } catch (cause) {
      const aborted = cause instanceof Error && cause.name === 'AbortError';
      done = {
        type: 'replayDone',
        status: 'fail',
        aborted,
        durationMs: Date.now() - startedAt,
        ...(aborted ? {} : { error: cause instanceof Error ? cause.message : String(cause) }),
      };
    }
    await context?.close().catch(() => {});
    replayController = null;
    session.activity = null;
    server.broadcast(done);
  };

  // Export an .mp4 / .gif: replay the curated timeline in a fresh, capture-free
  // window while capturing frames (recordReplay), then assemble to disk. The
  // user watches the clean replay happen; the window/frames are always released.
  const exportVideo = async (format: 'mp4' | 'gif'): Promise<void> => {
    if (session.activity) return;
    const steps = [...store.list()];
    if (steps.length === 0) return;
    session.activity = 'export';
    const path = resolve(outputDir, `humanjs-recording.${format}`);
    let context: BrowserContext | undefined;
    let recording: Awaited<ReturnType<typeof recordReplay>> | undefined;
    // A failing step doesn't throw (recordReplay returns a partial Recording) —
    // capture the first failure so we can flag the video as truncated.
    let firstFailure: { index: number; type: string; error?: string } | undefined;
    let done: ServerMessage;
    try {
      const browser = await liveBrowser();
      context = await browser.newContext({ viewport: null });
      const page = await context.newPage();
      recording = await recordReplay(page, steps, {
        personality: session.personality,
        secrets: timelineSecrets(steps),
        onStep: ({ index, type, status, error }) => {
          if (status === 'fail' && !firstFailure) {
            firstFailure = { index, type, ...(error ? { error } : {}) };
          }
        },
      });
      if (format === 'mp4') await recording.toVideo(path);
      else await recording.toGif(path);
      const warning = firstFailure
        ? `replay failed at step ${firstFailure.index + 1} (${firstFailure.type})${firstFailure.error ? `: ${firstFailure.error}` : ''}`
        : undefined;
      done = { type: 'exported', path, ...(warning ? { partial: true, warning } : {}) };
      console.log(`  Exported ${format} → ${path}${warning ? ` (partial — ${warning})` : ''}`);
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      done = { type: 'exportFailed', format, error };
      console.warn(`  ${format} export failed: ${error}`);
    }
    await recording?.dispose().catch(() => {});
    await context?.close().catch(() => {});
    session.activity = null;
    server.broadcast(done);
  };

  const browser = await liveBrowser();
  // `viewport: null` lets the page fill the real window — a person drives this.
  const context = await browser.newContext({ viewport: null });
  // Attach capture before the first page exists so the init script applies.
  await attachCapture(context, (action) => session.capture(action), options.recorderPath);

  let recordingClosed = false;
  const onRecordingClosed = (): void => {
    if (recordingClosed) return;
    recordingClosed = true;
    session.recordingClosed();
    options.onRecordingClosed?.();
  };
  context.on('page', (opened) => {
    opened.on('close', () => {
      if (context.pages().length === 0) onRecordingClosed();
    });
  });
  // A crash, or a platform where the browser goes with its last window.
  browser.on('disconnected', onRecordingClosed);

  const page = await context.newPage();

  return {
    url: server.url,
    singleUseUrl: server.singleUseUrl,
    page,
    async close() {
      recordingClosed = true; // closing the session is not the person closing the window
      session.close();
      await currentBrowser?.close().catch(() => {});
      await server.close();
    },
  };
}

/**
 * The command line: open a session on `targetUrl`, show its dashboard, and keep
 * it running until the process is interrupted.
 */
export async function start(targetUrl: string): Promise<void> {
  const session = await openSession(targetUrl, {
    onRecordingClosed: () => {
      console.log('');
      console.log('  The recording window was closed. Your steps are still in the dashboard:');
      console.log(`  ${session.url}`);
      console.log('  Export them from there. Press Ctrl+C to end the session.');
      console.log('');
    },
  });

  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    await session.close();
    process.exit(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => void shutdown());
  }

  openInBrowser(session.singleUseUrl);

  try {
    await session.page.goto(targetUrl);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(`  Couldn't load ${targetUrl}: ${reason}`);
    console.warn('  Navigate manually in the Chromium window.');
  }

  console.log('');
  console.log('  HumanJS Generator');
  console.log(`  Dashboard:  ${session.url}`);
  console.log(`  Recording:  ${targetUrl}`);
  console.log('');
  console.log('  Interact with the Chromium window, then export from the dashboard.');
  console.log('  The dashboard only opens with the link above. Press Ctrl+C to end the session.');
  console.log('');
}
