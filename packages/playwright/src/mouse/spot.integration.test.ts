import { type ActionResult, createRng, type Point, resolvePersonality } from '@humanjs/core';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createHuman, type Human } from '../index';
import { executeClick, executeHover, type MouseContext } from './index';

/**
 * Real-browser tests for where on an element the cursor goes, and whether the
 * library knows afterwards where it left it: elements that do not fill their
 * box, elements scrolled out of a panel, elements that react to the cursor.
 */

const TRACK = `<script>
  window.hits = []; window.at = null;
  addEventListener('click', (e) => window.hits.push(e.target.id || e.target.tagName), true);
  addEventListener('mousemove', (e) => { window.at = { x: e.clientX, y: e.clientY }; }, true);
</script>`;

/** Different spots inside the element, since each seed aims at a different one. */
const SEEDS = ['a', 'b', 'c', 'd', 'e'];

describe('the spot an action lands on (integration)', () => {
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

  const open = async (body: string, speed: 'fast' | 'instant', seed = 'spot'): Promise<Human> => {
    await page?.context().close();
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    page = await context.newPage();
    page.setDefaultTimeout(2000);
    await page.setContent(`<!doctype html><body style="margin:0">${body}${TRACK}</body>`);
    results = [];
    return createHuman(page, {
      speed,
      seed,
      cursor: false,
      personality: { extends: 'careful', mouse: { misclickProbability: 0 } },
      plugins: [{ name: 'spy', afterAction: (_action, result) => void results.push(result) }],
    });
  };
  /** The same page, for the actions themselves, which keep track of the cursor. */
  const openTracked = async (body: string, speed: 'fast' | 'instant') => {
    await open(body, speed);
    let known: Point = { x: 0, y: 0 };
    const ctx: MouseContext = {
      page,
      speed,
      personality: resolvePersonality({
        extends: 'careful',
        mouse: { misclickProbability: 0 },
      }),
      rng: createRng('spot'),
      sideRng: createRng('spot/side'),
      reaimRng: createRng('spot/reaim'),
      overshootRng: createRng('spot/overshoot'),
      getMousePosition: () => known,
      setMousePosition: (point) => {
        known = point;
      },
    };
    return { ctx, known: () => known };
  };
  const hits = () => page.evaluate('window.hits');
  /** The page's own account of where the cursor is. */
  const cursor = () => page.evaluate('window.at') as Promise<Point>;

  describe('on an element that does not fill its box', () => {
    // The end of one line and the start of the next: the box around both has
    // the paragraph's own text in its middle.
    const WRAPPED = `<p style="margin:40px;width:300px;font:16px/24px monospace">
      Please read all of the <a id="link" href="#terms">terms of service</a> before going on.
    </p>`;

    for (const speed of ['fast', 'instant'] as const) {
      it(`clicks a link that wraps onto a second line (speed: ${speed})`, async () => {
        const human = await open(WRAPPED, speed);
        const lines = await page.evaluate('link.getClientRects().length');
        expect(lines).toBe(2);
        await human.click('#link');
        expect(await hits()).toEqual(['link']);
      });
    }

    it('clicks a rotated bar, whichever part of its box it aimed for', async () => {
      for (const seed of SEEDS) {
        const human = await open(
          `<div id="bar" style="position:absolute;left:250px;top:250px;width:200px;height:24px;background:#ccc;transform:rotate(45deg)"></div>`,
          'fast',
          seed,
        );
        await human.click('#bar');
        expect(await hits()).toEqual(['bar']);
      }
    });
  });

  describe('knows where the cursor ended up', () => {
    const NESTED = `<div style="margin:100px;width:300px;height:200px;overflow:auto">
      <div style="height:300px"></div>
      <button id="deep" style="display:block;width:200px;height:40px">Deep</button>
      <div style="height:300px"></div>
    </div>`;
    const BELOW = `<div style="height:2300px"></div>
      <button id="deep" style="display:block;width:200px;height:40px">Deep</button>
      <div style="height:900px"></div>`;

    for (const speed of ['fast', 'instant'] as const) {
      for (const [where, body] of [
        ['scrolled out of a panel', NESTED],
        ['below the fold', BELOW],
      ] as const) {
        it(`after clicking a target ${where} (speed: ${speed})`, async () => {
          const { ctx, known } = await openTracked(body, speed);
          const { target } = await executeClick('#deep', ctx);
          expect(await hits()).toEqual(['deep']);
          const real = await cursor();
          expect(Math.abs(known().x - real.x)).toBeLessThan(1);
          expect(Math.abs(known().y - real.y)).toBeLessThan(1);
          expect(target).toEqual(known());
        });
      }
    }

    it('after hovering a target that something sticky covers until it is scrolled', async () => {
      const { ctx, known } = await openTracked(
        `<div style="position:fixed;left:0;right:0;bottom:0;height:120px;background:#eee"></div>
        <div style="height:520px"></div>
        <button id="deep" style="display:block;width:200px;height:40px">Deep</button>
        <div style="height:900px"></div>`,
        'fast',
      );
      const { target } = await executeHover('#deep', ctx);
      const real = await cursor();
      expect(Math.abs(known().y - real.y)).toBeLessThan(1);
      expect(target).toEqual(known());
    });
  });

  describe('a target that moves without getting away', () => {
    it('is not reported for lifting a few pixels under the cursor', async () => {
      const human = await open(
        `<style>#b { position:absolute; left:300px; top:250px; width:160px; height:50px }
          #b:hover { transform: translateY(-4px) }</style><button id="b">Buy</button>`,
        'fast',
      );
      await human.click('#b');
      expect(await hits()).toEqual(['b']);
      expect(results[0]).not.toHaveProperty('targetShifts');
    });
  });

  it('does the same after a target that moved as after one that did not', async () => {
    // The second click of a seeded run, with and without a shift in the first.
    const secondClick = async (shifts: boolean) => {
      const human = await open(
        `<div id="top" style="height:100px"></div>
        <button id="save" style="display:block;width:240px;height:60px">Save</button>
        <button id="next" style="position:absolute;left:400px;top:400px;width:240px;height:60px">Next</button>
        <script>
          let moves = 0;
          addEventListener('mousemove', () => {
            if (${shifts} && ++moves === 8) document.getElementById('top').style.height = '200px';
          }, true);
        </script>`,
        'fast',
      );
      await human.click('#save');
      await human.click('#next');
      expect(await hits()).toEqual(['save', 'next']);
      expect(results[0]?.targetShifts?.length ?? 0).toBe(shifts ? 1 : 0);
      return cursor();
    };
    expect(await secondClick(true)).toEqual(await secondClick(false));
  });

  it('move() has arrived even if the element goes away when it is reached', async () => {
    const human = await open(
      `<div id="ghost" style="position:absolute;left:300px;top:250px;width:160px;height:50px;background:#ccc"></div>
      <script>ghost.addEventListener('mouseenter', () => ghost.remove());</script>`,
      'fast',
    );
    const started = Date.now();
    await human.move('#ghost');
    expect(Date.now() - started).toBeLessThan(2000);
    const at = await cursor();
    expect(at.x).toBeGreaterThan(299);
    expect(at.x).toBeLessThan(461);
  });
});
