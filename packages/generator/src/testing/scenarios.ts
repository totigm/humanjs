import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { type Recorded, record } from './recording';
import { type Site, serveSite } from './site';

/** Someone using a page, and the steps the recorder should say they did. */
export interface Scenario {
  readonly name: string;
  readonly path: string;
  readonly act: (page: Page, steps: () => readonly string[]) => Promise<void>;
  readonly steps: readonly unknown[];
  /** Why the result is not compared with a replay, for steps nothing can replay yet. */
  readonly notReplayed?: string;
}

/** A page that notes down what happens to it. */
export const html = (body: string, script = ''): string => `<!doctype html>
<meta charset="utf-8">
<style>* { margin: 0; font: 16px sans-serif } input, button, select { margin: 4px }</style>
${body}
<ol id="log"></ol>
<script>
  const log = (text) => {
    const li = document.createElement('li');
    li.textContent = text + ';';
    document.querySelector('#log').append(li);
  };
  ${script}
</script>`;

/** Clicks, noted by the id of the element that got them. */
export const LOG_CLICKS = `addEventListener('click', (e) => { if (e.target.id) log('click ' + e.target.id); });`;

/** Press, move and release, the way a hand does. */
export async function drag(
  page: Page,
  from: readonly [number, number],
  to: readonly [number, number],
): Promise<void> {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 4 });
  await page.mouse.move(...to, { steps: 4 });
  await page.mouse.up();
}

/**
 * Tests that record each scenario, then replay the steps, and export and run
 * them, each on a fresh page that has to end up like the first one.
 */
export function playScenarios(
  pages: Readonly<Record<string, string>>,
  scenarios: readonly Scenario[],
): { readonly browser: () => Browser; readonly site: () => Site } {
  let browser: Browser;
  let site: Site;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    site = await serveSite(pages);
  });
  afterAll(async () => {
    await browser.close();
    await site.close();
  });

  for (const { name, path, act, steps, notReplayed } of scenarios) {
    describe(name, () => {
      let recording: Promise<Recorded> | undefined;
      const recorded = (): Promise<Recorded> => {
        recording ??= record(browser, inject('recorderPath'), `${site.origin}${path}`, act);
        return recording;
      };

      it('is recorded as what the person did', async () => {
        expect((await recorded()).steps).toEqual([`goto ${path}`, ...steps]);
      });

      it.skipIf(notReplayed)('ends the same when replayed', async () => {
        const { replayed, final } = await recorded();
        expect(await replayed()).toEqual(final);
      });

      it.skipIf(notReplayed)('ends the same when exported and run', async () => {
        const { exported, final } = await recorded();
        expect(await exported()).toEqual(final);
      });
    });
  }
  return { browser: () => browser, site: () => site };
}
