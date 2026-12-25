import type { ActionResult } from '@humanjs/core';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createHuman, type Human } from '../index';

/**
 * Real-browser tests for the two ends of a drag: pages that react to being
 * grabbed, and drop targets that are not on the screen yet.
 *
 * The page writes down where the button went down and up, so each test says
 * what was grabbed and what it was dropped on.
 */

const TRACK = `<script>
  window.grabbed = null; window.dropped = null; window.clicks = []; window.buttons = 0;
  addEventListener('mousedown', (e) => { window.grabbed = e.target.id; }, true);
  addEventListener('mouseup', (e) => {
    const zone = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el.id === 'zone');
    window.dropped = zone ? 'zone' : 'nothing';
  }, true);
  addEventListener('click', (e) => window.clicks.push(e.target.id), true);
  addEventListener('mousemove', (e) => { window.buttons = e.buttons; }, true);
</script>`;

const box = (id: string, left: number, top: number, more = '') =>
  `<div id="${id}" style="position:absolute;left:${left}px;top:${top}px;width:90px;height:80px;background:#ccc" ${more}>${id}</div>`;

describe('drag (integration)', () => {
  let browser: Browser;
  let page: Page;
  let results: ActionResult[];

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => {
    await browser?.close();
  });
  afterEach(async () => {
    await page?.context().close();
  });

  const open = async (body: string, speed: 'fast' | 'instant'): Promise<Human> => {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    page = await context.newPage();
    page.setDefaultTimeout(3000);
    await page.setContent(`<!doctype html><body style="margin:0">${body}${TRACK}</body>`);
    results = [];
    return createHuman(page, {
      speed,
      seed: 'drag',
      cursor: false,
      personality: { extends: 'careful', mouse: { misclickProbability: 0 } },
      plugins: [{ name: 'spy', afterAction: (_action, result) => void results.push(result) }],
    });
  };
  const seen = () =>
    page.evaluate(() => {
      const { grabbed, dropped } = window as unknown as Record<string, unknown>;
      return { grabbed, dropped };
    });
  /** Which buttons the page thinks are down, asked with a move of its own. */
  const buttonsDown = async () => {
    await page.mouse.move(5, 5);
    return page.evaluate('window.buttons');
  };

  for (const speed of ['fast', 'instant'] as const) {
    describe(`speed: ${speed}`, () => {
      it('finishes when the drop target changes its name on being offered something', async () => {
        const human = await open(
          `${box('card', 60, 60)}${box('zone', 500, 350)}
          <script>
            zone.textContent = 'Drag files here';
            card.addEventListener('mousedown', () => { zone.textContent = 'Release to drop'; });
          </script>`,
          speed,
        );
        await human.drag('#card', page.getByText('Drag files here'));
        expect(await seen()).toEqual({ grabbed: 'card', dropped: 'zone' });
        expect(await buttonsDown()).toBe(0);
      });

      it('finishes when a second element that matches appears', async () => {
        const human = await open(
          `${box('card', 60, 60)}${box('zone', 500, 350, 'class="slot"')}
          <script>
            card.addEventListener('mousedown', () => {
              const placeholder = document.createElement('div');
              placeholder.className = 'slot';
              document.body.append(placeholder);
            });
          </script>`,
          speed,
        );
        await human.drag('#card', '.slot');
        expect(await seen()).toEqual({ grabbed: 'card', dropped: 'zone' });
      });

      // The window is 600 tall. The first two pairs fit in it together, once it
      // is scrolled; in the last two the drop has to be scrolled to in mid-drag.
      for (const [cardY, zoneY] of [
        [400, 700],
        [400, 860],
        [60, 1500],
        [1700, 100],
      ] as const) {
        it(`drops on a target that is off screen (${cardY} → ${zoneY})`, async () => {
          const human = await open(
            `<div style="height:2600px"></div>${box('card', 60, cardY)}${box('zone', 400, zoneY)}`,
            speed,
          );
          await human.drag('#card', '#zone');
          expect(await seen()).toEqual({ grabbed: 'card', dropped: 'zone' });
          // The page held still. What moved it was the drag itself.
          expect(results.at(-1)).not.toHaveProperty('targetShifts');
        });
      }

      it('drops on an off-screen target when the browser runs the drag', async () => {
        const human = await open(
          `<div style="height:2600px"></div>
          ${box('card', 60, 60, 'draggable="true"')}${box('zone', 400, 1500)}
          <script>
            zone.addEventListener('dragover', (e) => e.preventDefault());
            zone.addEventListener('drop', (e) => { e.preventDefault(); window.received = true; });
          </script>`,
          speed,
        );
        await human.drag('#card', '#zone');
        expect(await page.evaluate('window.received')).toBe(true);
      });

      it('keeps a raw point on the source it was read from', async () => {
        const human = await open(
          `<div style="height:2600px"></div>${box('card', 60, 400)}${box('zone', 400, 700)}`,
          speed,
        );
        await human.drag({ x: 100, y: 440 }, '#zone');
        expect(await seen()).toEqual({ grabbed: 'card', dropped: 'zone' });
      });

      it('lets go, without clicking the source, when the target cannot be reached', async () => {
        const human = await open(
          `${box('card', 60, 60)}
          <div id="zone" style="position:fixed;left:100px;top:2000px;width:80px;height:80px"></div>`,
          speed,
        );
        await expect(human.drag('#card', '#zone')).rejects.toThrow(
          /could not be brought into view/,
        );
        expect(await buttonsDown()).toBe(0);
        expect(await page.evaluate('window.clicks')).not.toContain('card');
        expect((await seen()).dropped).toBe('nothing');
      });
    });
  }
});
