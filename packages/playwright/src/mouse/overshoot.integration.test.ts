import type { ActionResult } from '@humanjs/core';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createHuman, type Human } from '../index';

/**
 * Real-browser tests for `mouse.overshootProbability`, at 1 so that every
 * approach that can overshoot does. The page writes down where the cursor went;
 * what is checked is that it passed the target, came back, and that the action
 * was none the worse for it.
 */

const PAGE = `<!doctype html><body style="margin:0;height:600px">
  <div id="top" style="height:240px"></div>
  <button id="delete" style="display:block;margin:0 0 0 300px;width:240px;height:60px">Delete</button>
  <button id="save" style="display:block;margin:0 0 0 300px;width:240px;height:60px">Save</button>
  <div id="handle" draggable="true" style="position:absolute;left:500px;top:480px;width:30px;height:30px"></div>
  <script>
    window.moves = [];
    window.seen = [];
    window.onMove = [];
    document.addEventListener('mousemove', (e) => {
      window.moves.push({ x: e.clientX, y: e.clientY });
      window.onMove[window.moves.length]?.();
    }, true);
    for (const type of ['click', 'mousedown'])
      document.addEventListener(type, (e) => window.seen.push(type + ' ' + e.target.id), true);
  </script>
</body>`;

interface Point {
  readonly x: number;
  readonly y: number;
}

const START: Point = { x: 20, y: 20 };

/** How far past `end` the moves went, along the line from `START` to it. */
function furthestPast(moves: readonly Point[], end: Point): number {
  const reach = Math.hypot(end.x - START.x, end.y - START.y);
  const along = (point: Point) =>
    ((point.x - START.x) * (end.x - START.x) + (point.y - START.y) * (end.y - START.y)) / reach;
  return Math.max(...moves.map(along)) - reach;
}

describe('mouse overshoot (integration)', () => {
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

  const open = async (
    options: { overshootProbability?: number; hasTouch?: boolean } = {},
  ): Promise<Human> => {
    const context = await browser.newContext({
      viewport: { width: 800, height: 600 },
      hasTouch: options.hasTouch ?? false,
    });
    page = await context.newPage();
    await page.setContent(PAGE);
    results = [];
    return createHuman(page, {
      personality: {
        extends: 'careful',
        mouse: {
          overshootProbability: options.overshootProbability ?? 1,
          misclickProbability: 0,
          // Straight, so that "past the target" is easy to measure.
          curvature: 0,
        },
      },
      seed: 'overshoot',
      speed: 'fast',
      initialMousePosition: START,
      plugins: [{ name: 'spy', afterAction: (_action, result) => void results.push(result) }],
    });
  };
  const moves = () => page.evaluate('window.moves') as Promise<Point[]>;
  const seen = () => page.evaluate('window.seen') as Promise<string[]>;

  const approaches: ReadonlyArray<readonly [string, (human: Human) => Promise<unknown>]> = [
    ['click', (human) => human.click('#save')],
    ['hover', (human) => human.hover('#save')],
    ['move', (human) => human.move({ x: 420, y: 330 })],
  ];
  for (const [name, act] of approaches) {
    it(`${name} passes the target and comes back`, async () => {
      const human = await open();
      await act(human);
      const path = await moves();
      expect(furthestPast(path, human.cursorPosition)).toBeGreaterThan(5);
      // Mouse events carry whole pixels, rounded down.
      const { x, y } = human.cursorPosition;
      expect(path.at(-1)).toEqual({ x: Math.floor(x), y: Math.floor(y) });
    });

    it(`${name} goes straight there at probability 0`, async () => {
      const human = await open({ overshootProbability: 0 });
      await act(human);
      expect(furthestPast(await moves(), human.cursorPosition)).toBeLessThan(2);
    });
  }

  it('a drag overshoots before it takes hold, and not at the drop', async () => {
    const human = await open();
    const dropAt = { x: 700, y: 200 };
    await page.evaluate(() => {
      const spied = window as unknown as { moves: Point[]; grabbedAfter: number };
      document.getElementById('handle')?.removeAttribute('draggable');
      document.addEventListener('mousedown', () => {
        spied.grabbedAfter = spied.moves.length;
      });
    });
    await human.drag('#handle', dropAt);
    expect(await seen()).toContain('mousedown handle');
    const path = await moves();
    const grabbedAfter = (await page.evaluate('window.grabbedAfter')) as number;
    const grabbedAt = path[grabbedAfter - 1] as Point;
    expect(furthestPast(path.slice(0, grabbedAfter), grabbedAt)).toBeGreaterThan(5);
    expect(Math.max(...path.slice(grabbedAfter).map((point) => point.x))).toBeLessThanOrEqual(701);
  });

  it('still lands on a target that moved while the cursor was coming back', async () => {
    const human = await open();
    // The way there takes 26 moves. A few into the way back, everything slides
    // down by one row, and Delete is where Save was.
    await page.evaluate(() => {
      (window as unknown as { onMove: Array<() => void> }).onMove[32] = () => {
        (document.getElementById('top') as HTMLElement).style.height = '300px';
      };
    });
    await human.click('#save');
    expect(await seen()).toEqual(['mousedown save', 'click save']);
    expect(results.at(-1)?.targetShifts).toEqual([{ dx: 0, dy: 60 }]);
  });

  it('does not overshoot a target there is no room past, or a short reach', async () => {
    const human = await open();
    await human.move({ x: 799, y: 599 });
    const there = (await moves()).length;
    await human.move({ x: 760, y: 560 });
    // One plain path each: with a way back there would be about twice as many.
    expect(there).toBeLessThanOrEqual(26);
    expect((await moves()).length - there).toBeLessThanOrEqual(26);
  });

  it('never happens with a finger', async () => {
    const human = await open({ hasTouch: true });
    expect(human.pointer).toBe('touch');
    await human.hover('#save');
    expect(await moves()).toEqual([]);
  });
});
