import { replayTimeline } from '@humanjs/playwright';
import type { Browser, Page } from 'playwright';
import { attachCapture } from '../capture/attach';
import { NAV_INTENT } from '../capture/types';
import { generateCode } from '../export';
import { createDashboardServer } from '../server';
import { Session } from '../session';
import { runExported } from './run-exported';

const VIEWPORT = { width: 900, height: 700 };

export interface Recorded {
  /** One line per step: its type, its target and what it carries. */
  readonly steps: readonly string[];
  /** What each field that was typed in held afterwards, where that was recorded. */
  readonly held: readonly (string | undefined)[];
  /** What the page looked like when the person was done. */
  readonly final: unknown;
  /** The same page after replaying the timeline, and after running the exported script. */
  replayed(): Promise<unknown>;
  exported(): Promise<unknown>;
  readonly script: string;
}

/** What one of the recorded steps says, without its other candidates. */
function line({ type, params, inputValue, outside }: Session['steps'][number]): string {
  const { target, from, to, key, url, within, axis, values, names, text, control } = params;
  const parts = [
    outside && `[${outside.place}]`,
    Array.isArray(params.modifiers) && `[${params.modifiers.join('+')}]`,
    type,
    target ?? key ?? (url === undefined ? undefined : new URL(String(url)).pathname),
    from !== undefined && `${from} -> ${to}`,
    within !== undefined && `in ${within}`,
    axis,
    control !== undefined && `(${control})`,
    (inputValue ?? text ?? values ?? names) !== undefined &&
      `= ${JSON.stringify(inputValue ?? text ?? values ?? names)}`,
  ];
  return parts.filter(Boolean).join(' ');
}

/** Everything the scenarios compare: what each control holds, and what the page noted down. */
function readPage(page: Page): Promise<unknown> {
  return page.evaluate(() => {
    const controls: unknown[] = [];
    const visit = (root: ParentNode): void => {
      for (const el of root.querySelectorAll('*')) {
        if (el instanceof HTMLInputElement) controls.push(el.checked, el.value);
        else if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
          controls.push(el.value);
        } else if (el instanceof HTMLElement && el.isContentEditable) controls.push(el.innerText);
        if (el.shadowRoot) visit(el.shadowRoot);
      }
    };
    visit(document);
    const log = document.querySelector('#log')?.textContent;
    return { path: location.pathname, controls, log, scrollY: Math.round(scrollY) };
  });
}

/**
 * Record what `act` does on a page, with raw Playwright input: a mouse and a
 * keyboard, as the browser would get them from a person.
 */
export async function record(
  browser: Browser,
  recorderPath: string,
  url: string,
  act: (page: Page, steps: () => readonly string[]) => Promise<void>,
): Promise<Recorded> {
  const server = await createDashboardServer();
  const session = new Session({
    targetUrl: url,
    server,
    outputDir: '/nowhere',
    replay: () => {},
    cancelReplay: () => {},
    exportVideo: () => {},
  });
  const context = await browser.newContext({ viewport: VIEWPORT });
  await attachCapture(context, (action) => session.capture(action), recorderPath);
  const page = await context.newPage();
  await page.goto(url);
  await act(page, () => session.steps.map(line));

  // Leaving the page is what makes the recorder finish what it was waiting on.
  // The answer to a call through its channel comes after everything sent before.
  for (const frame of page.frames()) {
    await frame.evaluate(async (type) => {
      // Some events, `selectionchange` among them, come with the next frame.
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
      window.dispatchEvent(new Event('pagehide'));
      const emit = (window as unknown as Record<string, (action: unknown) => Promise<void>>)
        .__humanjsEmit;
      await emit?.({ type, params: {} });
    }, NAV_INTENT);
  }
  const final = await readPage(page);
  const steps = session.steps.map(line);
  const held = session.steps
    .filter(({ type }) => type === 'type' || type === 'paste')
    .map(({ fieldValue }) => fieldValue);
  const replayable = session.runnable.list();
  const script = generateCode(session.steps, { format: 'script' });
  await context.close();
  session.close();
  await server.close();

  const onFreshPage = async (run: (fresh: Page) => Promise<void>): Promise<unknown> => {
    const fresh = await browser.newContext({ viewport: VIEWPORT });
    try {
      const replayPage = await fresh.newPage();
      replayPage.setDefaultTimeout(5_000);
      await run(replayPage);
      return await readPage(replayPage);
    } finally {
      await fresh.close();
    }
  };

  return {
    steps,
    held,
    final,
    script,
    replayed: () =>
      onFreshPage(async (fresh) => {
        const result = await replayTimeline(fresh, replayable, { speed: 'instant', cursor: false });
        const failed = result.steps.find((step) => step.status === 'fail');
        if (failed) throw new Error(`step ${failed.index + 1} (${failed.type}): ${failed.error}`);
      }),
    exported: () => onFreshPage((fresh) => runExported(script, fresh)),
  };
}
