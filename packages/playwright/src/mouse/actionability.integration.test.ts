import type { ActionResult, HumanPlugin } from '@humanjs/core';
import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type CreateHumanOptions, createHuman, type Human } from '../index';

/**
 * Real-browser tests for the promise that a humanized action is as
 * trustworthy as the plain Playwright one it stands in for.
 *
 * A humanized click measures its target, spends most of a second getting
 * there, and only then commits. Everything here is about what the page did
 * in the meantime — covered the target, disabled it, moved it — and each
 * case is run against real chromium because the guarantees under test are
 * Playwright's own actionability checks; a mocked `Page` has none.
 *
 * The humanized runs use `speed: 'fast'`: the full approach (path, dwell,
 * re-aim) at a fraction of the wall-clock time. Layout shifts are triggered
 * by counting the page's own `mousemove` events rather than by a timer, so
 * "during the approach" does not depend on how fast the machine is.
 */

/** Records what the page actually received, wherever it landed. */
const TRACK = `
  window.hits = [];
  window.lastMove = null;
  document.addEventListener('click', (e) => window.hits.push(e.target.id || e.target.tagName), true);
  document.addEventListener('mousemove', (e) => { window.lastMove = { x: e.clientX, y: e.clientY }; }, true);
`;

/** Runs `fn` once, on the page's `n`th mousemove — i.e. while the cursor is mid-flight. */
const ON_NTH_MOVE = `
  window.onNthMove = (n, fn) => {
    let moves = 0;
    document.addEventListener('mousemove', () => { if (++moves === n) fn(); }, true);
  };
`;

const COVERED = `<body style="margin:0">
  <button id="buy" style="position:absolute;left:200px;top:200px;width:200px;height:60px">Buy</button>
  <div id="overlay" style="position:fixed;inset:0;background:rgba(0,0,0,.4)"></div>
  <script>${TRACK}</script>
</body>`;

const DISABLED = `<body style="margin:0">
  <button id="submit" disabled style="position:absolute;left:200px;top:200px;width:200px;height:60px">Submit</button>
  <script>${TRACK}</script>
</body>`;

// Mid-approach the block above grows by one row: Save drops 60px and Delete
// slides into the exact box Save was measured at.
const SHIFTING = `<body style="margin:0">
  <div id="top" style="height:240px"></div>
  <button id="delete" style="display:block;margin:0;width:240px;height:60px">Delete account</button>
  <button id="save" style="display:block;margin:0;width:240px;height:60px">Save</button>
  <script>${TRACK}${ON_NTH_MOVE}
    onNthMove(8, () => { document.getElementById('top').style.height = '300px'; });
  </script>
</body>`;

interface Session {
  readonly page: Page;
  readonly human: Human;
  /** Every `ActionResult` the session's plugins were handed. */
  readonly results: ActionResult[];
  readonly hits: () => Promise<string[]>;
}

describe('humanized actions keep Playwright’s guarantees (integration)', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    await browser?.close();
  });

  const open = async (html: string, options: CreateHumanOptions = {}): Promise<Session> => {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const page = await context.newPage();
    page.setDefaultTimeout(1500); // the refusals below wait this long, by design
    await page.setContent(html);
    const results: ActionResult[] = [];
    const spy: HumanPlugin = {
      name: 'spy',
      afterAction: (_action, result) => {
        results.push(result);
      },
    };
    const human = await createHuman(page, {
      personality: 'careful',
      seed: 'actionability',
      speed: 'fast',
      ...options,
      plugins: [spy, ...(options.plugins ?? [])],
    });
    return { page, human, results, hits: () => page.evaluate('window.hits') as Promise<string[]> };
  };

  describe('the same page gives the same answer in both speeds', () => {
    for (const speed of ['fast', 'instant'] as const) {
      it(`refuses to click a covered target (speed: ${speed})`, async () => {
        const { human, hits } = await open(COVERED, { speed });
        await expect(human.click('#buy')).rejects.toThrow(/intercepts pointer events/);
        // In particular: the overlay did not get the click instead.
        expect(await hits()).toEqual([]);
      });

      it(`refuses to click a disabled target (speed: ${speed})`, async () => {
        const { human, hits } = await open(DISABLED, { speed });
        await expect(human.click('#submit')).rejects.toThrow(/not enabled/);
        expect(await hits()).toEqual([]);
      });

      it(`clicks what was asked for when the layout shifts (speed: ${speed})`, async () => {
        const { human, hits } = await open(SHIFTING, { speed });
        await human.click('#save');
        expect(await hits()).toEqual(['save']);
      });

      it(`refuses to hover a covered target (speed: ${speed})`, async () => {
        const { human } = await open(COVERED, { speed });
        await expect(human.hover('#buy')).rejects.toThrow(/intercepts pointer events/);
      });

      it(`waits for a target that is not visible yet (speed: ${speed})`, async () => {
        const { human, hits } = await open(
          `<body style="margin:0">
            <button id="late" style="display:none;margin:200px;width:200px;height:60px">Late</button>
            <script>${TRACK}
              setTimeout(() => { document.getElementById('late').style.display = 'block'; }, 300);
            </script>
          </body>`,
          { speed },
        );
        await human.click('#late');
        expect(await hits()).toEqual(['late']);
      });
    }
  });

  describe('a target that moves during the approach', () => {
    it('is followed, and the shift is reported on the action result', async () => {
      const { human, results, hits } = await open(SHIFTING);
      await human.click('#save');

      expect(await hits()).toEqual(['save']);
      expect(results).toHaveLength(1);
      expect(results[0]?.type).toBe('click');
      // One row was inserted above: 60px straight down, re-aimed once.
      expect(results[0]?.targetShifts).toEqual([{ dx: 0, dy: 60 }]);
    });

    it('is noticed on a page that is too busy to answer when the cursor arrives', async () => {
      // Whatever moved the target is often still running. This page works for
      // most of a second each time the cursor stops.
      const { page, human, results, hits } = await open(SHIFTING);
      await page.evaluate(() => {
        let arrived: ReturnType<typeof setTimeout>;
        addEventListener('mousemove', () => {
          clearTimeout(arrived);
          arrived = setTimeout(() => {
            const started = performance.now();
            while (performance.now() - started < 900);
          }, 30);
        });
      });
      await human.click('#save');

      expect(await hits()).toEqual(['save']);
      expect(results[0]?.targetShifts).toEqual([{ dx: 0, dy: 60 }]);
    });

    it('leaves the result untouched when the page holds still', async () => {
      const { human, results, hits } = await open(
        `<body style="margin:0">
          <button id="save" style="margin:200px;width:240px;height:60px">Save</button>
          <script>${TRACK}</script>
        </body>`,
      );
      await human.click('#save');

      expect(await hits()).toEqual(['save']);
      expect(results[0]).not.toHaveProperty('targetShifts');
    });

    it('reports nothing in instant mode — there is no approach to be overtaken during', async () => {
      const { human, results } = await open(SHIFTING, { speed: 'instant' });
      await human.click('#save');
      expect(results[0]).not.toHaveProperty('targetShifts');
    });

    it('is written to the recorded timeline, on the action it happened to', async () => {
      const { human, results } = await open(SHIFTING);
      const rec = await human.record({ video: false }, async () => {
        await human.click('#save');
      });

      expect(rec.timeline.events).toHaveLength(1);
      expect(rec.timeline.events[0]).toMatchObject({
        type: 'click',
        targetShifts: [{ dx: 0, dy: 60 }],
      });
      // `record` wraps the click; the shift belongs to the click alone.
      expect(results.map((r) => r.type)).toEqual(['click', 'record']);
      expect(results[1]).not.toHaveProperty('targetShifts');
    });

    it('stops chasing after three re-aims and still lands on the right element', async () => {
      // A button that jumps to the other side of the page whenever the cursor
      // reaches it, five times over. The cursor gives chase three times; the
      // click that follows is element-relative, so it lands on the button
      // once it finally stays put — never on the empty spot it left behind.
      const { human, results, hits } = await open(
        `<body style="margin:0;height:600px">
          <button id="runaway" style="position:absolute;left:80px;top:80px;width:160px;height:50px">Catch me</button>
          <script>${TRACK}
            const spots = [[520, 420], [80, 420], [520, 80], [300, 260], [80, 80]];
            const el = document.getElementById('runaway');
            el.addEventListener('mouseenter', () => {
              const next = spots.shift();
              if (next) { el.style.left = next[0] + 'px'; el.style.top = next[1] + 'px'; }
            });
          </script>
        </body>`,
      );
      await human.click('#runaway');

      expect(await hits()).toEqual(['runaway']);
      expect(results[0]?.targetShifts).toHaveLength(3);
    });

    it('is followed on hover, which ends on the element', async () => {
      const { page, human, results } = await open(SHIFTING);
      await human.hover('#save');

      expect(results[0]?.targetShifts).toEqual([{ dx: 0, dy: 60 }]);
      const under = await page.evaluate(
        'document.elementFromPoint(window.lastMove.x, window.lastMove.y).id',
      );
      expect(under).toBe('save');
    });

    it('is followed on move, which ends on the element', async () => {
      const { page, human, results } = await open(SHIFTING);
      await human.move('#save');

      expect(results[0]?.targetShifts).toEqual([{ dx: 0, dy: 60 }]);
      const under = await page.evaluate(
        'document.elementFromPoint(window.lastMove.x, window.lastMove.y).id',
      );
      expect(under).toBe('save');
    });

    it('is followed by the implicit click of type(), so the text reaches the right field', async () => {
      const { page, human } = await open(
        `<body style="margin:0">
          <div id="top" style="height:200px"></div>
          <input id="search" style="display:block;margin:0;width:300px;height:40px" />
          <input id="name" style="display:block;margin:0;width:300px;height:40px" />
          <script>${ON_NTH_MOVE}
            onNthMove(8, () => { document.getElementById('top').style.height = '244px'; });
          </script>
        </body>`,
      );
      await human.type('#name', 'Ada');

      expect(await page.inputValue('#name')).toBe('Ada');
      expect(await page.inputValue('#search')).toBe('');
    });

    it('is followed at the grab of a drag, and the drop still lands', async () => {
      const { page, human, results } = await open(
        `<body style="margin:0">
          <div id="top" style="height:100px"></div>
          <div id="decoy" style="width:120px;height:50px;background:#c66">decoy</div>
          <div id="handle" style="width:120px;height:50px;background:#6c6">handle</div>
          <div id="zone" style="position:absolute;left:500px;top:400px;width:200px;height:120px;background:#ccd">zone</div>
          <script>${ON_NTH_MOVE}
            window.grabbed = null; window.dropped = null;
            document.addEventListener('mousedown', (e) => { window.grabbed = e.target.id; }, true);
            document.addEventListener('mouseup', (e) => { window.dropped = e.target.id; }, true);
            onNthMove(8, () => { document.getElementById('top').style.height = '150px'; });
          </script>
        </body>`,
      );
      await human.drag('#handle', '#zone');

      expect(await page.evaluate('window.grabbed')).toBe('handle');
      expect(await page.evaluate('window.dropped')).toBe('zone');
      expect(results[0]?.targetShifts).toEqual([{ dx: 0, dy: 50 }]);
    });

    it('refuses to grab a covered drag source', async () => {
      const { page, human } = await open(
        `<body style="margin:0">
          <div id="handle" style="position:absolute;left:100px;top:100px;width:120px;height:50px">handle</div>
          <div id="zone" style="position:absolute;left:500px;top:400px;width:200px;height:120px">zone</div>
          <div id="overlay" style="position:fixed;inset:0"></div>
          <script>
            window.grabbed = null;
            document.addEventListener('mousedown', (e) => { window.grabbed = e.target.id; }, true);
          </script>
        </body>`,
      );
      await expect(human.drag('#handle', '#zone')).rejects.toThrow(/intercepts pointer events/);
      expect(await page.evaluate('window.grabbed')).toBeNull();
    });
  });

  describe('the click lands exactly where the cursor came to rest', () => {
    // The dispatch goes through `locator.click({ position })`, and `position`
    // is measured from the padding box while the aim was picked inside the
    // border box. If that conversion were off, the cursor would visibly jump
    // by the border width at the moment of the click.
    const assertNoJump = async (page: Page) => {
      const { rest, click } = (await page.evaluate(
        '({ rest: window.rest, click: window.click })',
      )) as {
        rest: { x: number; y: number };
        click: { x: number; y: number };
      };
      expect(Math.abs(click.x - rest.x)).toBeLessThan(0.02);
      expect(Math.abs(click.y - rest.y)).toBeLessThan(0.02);
    };

    // The page records where the cursor was resting when the button went
    // down. Playwright's own click moves the mouse to its computed point just
    // before pressing, so compare against the last move *we* made instead:
    // the one that ended the approach.
    const APPROACH_END = `
      window.rest = null; window.click = null; const moves = [];
      document.addEventListener('mousemove', (e) => { moves.push({ x: e.clientX, y: e.clientY }); }, true);
      document.addEventListener('mousedown', () => { window.rest = moves[moves.length - 2] ?? moves[moves.length - 1]; }, true);
      document.addEventListener('click', (e) => { window.click = { x: e.clientX, y: e.clientY }; }, true);
    `;

    it('on a plain element', async () => {
      const { page, human } = await open(
        `<body style="margin:0">
          <button id="b" style="margin:150px;width:220px;height:70px">Go</button>
          <script>${APPROACH_END}</script>
        </body>`,
      );
      await human.click('#b');
      await assertNoJump(page);
    });

    it('on an element with a thick border', async () => {
      const { page, human } = await open(
        `<body style="margin:0">
          <button id="b" style="margin:150px;width:220px;height:70px;border:13px solid #333;padding:9px">Go</button>
          <script>${APPROACH_END}</script>
        </body>`,
      );
      await human.click('#b');
      await assertNoJump(page);
    });

    it('inside an iframe', async () => {
      // `boundingBox()` is page-relative while the click is dispatched
      // relative to an element in another frame; the two have to agree.
      const { page, human } = await open(
        `<body style="margin:0">
          <iframe id="f" style="margin:90px 0 0 130px;border:11px solid #999;width:400px;height:240px"></iframe>
        </body>`,
      );
      const frame = page.frames()[1];
      if (!frame) throw new Error('iframe did not attach');
      await frame.setContent(
        `<body style="margin:0">
          <button id="b" style="margin:40px;width:200px;height:60px;border:5px solid #333">Go</button>
          <script>${APPROACH_END}</script>
        </body>`,
      );
      await human.click(page.frameLocator('#f').locator('#b'));

      const { rest, click } = (await frame.evaluate(
        '({ rest: window.rest, click: window.click })',
      )) as { rest: { x: number; y: number } | null; click: { x: number; y: number } | null };
      // Landed, inside the frame, with no jump from where the approach ended.
      expect(click).not.toBeNull();
      expect(rest).not.toBeNull();
      expect(Math.abs((click?.x ?? 0) - (rest?.x ?? 99))).toBeLessThan(0.02);
      expect(Math.abs((click?.y ?? 0) - (rest?.y ?? 99))).toBeLessThan(0.02);
      expect(
        await frame.evaluate('document.elementFromPoint(window.click.x, window.click.y).id'),
      ).toBe('b');
    });
  });

  describe('the rest of the click family goes through the same door', () => {
    const BUTTONS = `<body style="margin:0">
      <button id="b" style="margin:150px;width:220px;height:70px">Go</button>
      <script>
        window.events = [];
        for (const type of ['click', 'dblclick', 'contextmenu']) {
          document.addEventListener(type, (e) => { e.preventDefault(); window.events.push(type + ':' + e.button); }, true);
        }
      </script>
    </body>`;

    it('doubleClick dispatches one double-click', async () => {
      const { page, human } = await open(BUTTONS);
      await human.doubleClick('#b');
      expect(await page.evaluate('window.events')).toEqual(['click:0', 'click:0', 'dblclick:0']);
    });

    it('rightClick dispatches a context-menu click', async () => {
      const { page, human } = await open(BUTTONS);
      await human.rightClick('#b');
      expect(await page.evaluate('window.events')).toEqual(['contextmenu:2']);
    });

    it('a raw point is clicked as given, with nothing to check against', async () => {
      const { human, hits } = await open(COVERED);
      // Coordinates inside the covered button: the caller owns the point, so
      // the click goes to whatever is there — the overlay.
      await human.click({ x: 300, y: 230 });
      expect(await hits()).toEqual(['overlay']);
    });

    it('check() toggles a checkbox and uncheck() restores it', async () => {
      const { page, human } = await open(
        `<body style="margin:0"><input id="c" type="checkbox" style="margin:200px;width:24px;height:24px" /></body>`,
      );
      await human.check('#c');
      expect(await page.isChecked('#c')).toBe(true);
      await human.uncheck('#c');
      expect(await page.isChecked('#c')).toBe(false);
    });

    it('scrolls to a target below the fold and clicks it', async () => {
      const { human, hits } = await open(
        `<body style="margin:0">
          <div style="height:2400px"></div>
          <button id="deep" style="display:block;width:240px;height:60px">Deep</button>
          <div style="height:900px"></div>
          <script>${TRACK}</script>
        </body>`,
      );
      await human.click('#deep');
      expect(await hits()).toEqual(['deep']);
    });
  });

  describe('actions that only borrow the approach are not held to hover’s checks', () => {
    // `selectOption` and `setInputFiles` have their own rules, looser than a
    // hover's. The cursor walks over for show; it must not veto, or stall, an
    // action Playwright itself would have carried out.

    it('upload() attaches to a hidden file input without waiting for it to appear', async () => {
      const { page, human } = await open(
        `<body><label for="f">Upload</label><input id="f" type="file" style="display:none" /></body>`,
      );
      const started = Date.now();
      await human.upload('#f', {
        name: 'note.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('hello'),
      });

      expect(await page.evaluate('document.getElementById("f").files[0].name')).toBe('note.txt');
      // Well under the 1500ms timeout: no visibility wait was attempted.
      expect(Date.now() - started).toBeLessThan(1000);
    });

    it('selectOption() works on a select that something is covering', async () => {
      const { page, human } = await open(
        `<body style="margin:0">
          <select id="s" style="margin:200px"><option value="a">A</option><option value="b">B</option></select>
          <div style="position:fixed;inset:0"></div>
        </body>`,
      );
      expect(await human.selectOption('#s', 'b')).toEqual(['b']);
      expect(await page.inputValue('#s')).toBe('b');
    });
  });
});
