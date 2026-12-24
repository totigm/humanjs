import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserContext, Frame, Page } from 'playwright';
import { parseCapturedAction } from './parse';
import { type CapturedAction, NAV_INTENT, type Outside } from './types';

/** The in-page recorder, bundled next to the CLI in `dist/`. */
const RECORDER_PATH = join(dirname(fileURLToPath(import.meta.url)), 'injected.js');

/**
 * A main-frame navigation within this window of the last in-page gesture
 * (pointerdown / keydown) is treated as a *consequence* of that gesture — a
 * clicked link, a submitted form, a typed search that updates the URL. The
 * gesture is already recorded and reproduces the navigation on replay, so we
 * don't also record a `goto` (which would navigate a second time). Navigations
 * with no recent gesture — the initial load, or the user typing a URL in the
 * address bar — are still captured.
 */
const NAV_AFTER_GESTURE_MS = 2500;

/** What an address bar can go to and a recording can go back to: not an error page. */
const RECORDABLE_URL = /^(?:https?|file):/i;

/**
 * Attach interaction capture to a browser context: expose the `__humanjsEmit`
 * binding the recorder calls, inject the recorder into every page, and report
 * main-frame navigations as `goto` actions. Each captured action is handed to
 * `onAction` in the order it occurred.
 *
 * The recording is of the first page's main frame. What happens in an iframe or
 * another tab is reported too, marked with where: a step that says it cannot be
 * replayed beats one that acts on the wrong page, and both beat a gap.
 *
 * Must be called before the first page is created so the init script and
 * binding apply to it.
 */
export async function attachCapture(
  context: BrowserContext,
  onAction: (action: CapturedAction) => void,
  recorderPath: string = RECORDER_PATH,
): Promise<void> {
  // Timestamp of the last in-page gesture (or recorded action). Used to tell a
  // user-driven navigation from one caused by an interaction we already logged.
  let lastGestureAt = 0;

  let recordedPage: Page | undefined;
  const outsideOf = (page: Page, frame: Frame): Pick<CapturedAction, 'outside'> => {
    let outside: Outside | undefined;
    if (page !== recordedPage) outside = { place: 'popup', url: page.url() };
    else if (frame !== page.mainFrame()) outside = { place: 'iframe', url: frame.url() };
    return outside ? { outside } : {};
  };

  await context.exposeBinding('__humanjsEmit', ({ page, frame }, payload: unknown) => {
    const action = parseCapturedAction(payload);
    if (action === null) return;
    lastGestureAt = Date.now();
    // Gesture pings only advance the clock — they aren't timeline steps.
    if (action.type === NAV_INTENT) return;
    onAction({ ...action, ...outsideOf(page, frame) });
  });
  await context.addInitScript({ path: recorderPath });

  // Main-frame navigations become `goto` steps. Dedupe consecutive identical
  // URLs (a single navigation can fire more than once).
  context.on('page', (page) => {
    recordedPage ??= page;
    let lastUrl = '';
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame()) return;
      const url = frame.url();
      if (!RECORDABLE_URL.test(url) || url === lastUrl) return;
      lastUrl = url;
      // Skip navigations that are the consequence of a just-recorded gesture
      // (clicked link, form submit, search-as-you-type) — replaying the gesture
      // navigates on its own; a `goto` here would double-navigate.
      if (Date.now() - lastGestureAt < NAV_AFTER_GESTURE_MS) return;
      onAction({ type: 'goto', params: { url }, ...outsideOf(page, frame) });
    });
  });
}
