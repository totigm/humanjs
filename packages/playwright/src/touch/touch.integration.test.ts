import type { ActionResult, HumanPlugin } from '@humanjs/core';
import { type Browser, type BrowserContextOptions, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type CreateHumanOptions, createHuman, type Human } from '../index';

/**
 * Real-browser tests for the touch pointer: what a page on a phone context
 * receives when HumanJS points with a finger.
 *
 * Every assertion is about events the page saw, because that is the whole
 * claim — a tap is a tap, a swipe is a swipe, and a touch screen has no
 * hover. A mocked `Page` cannot say any of that.
 *
 * A finger dispatches nothing on its way to a target, so a layout shift
 * "during the reach" cannot be triggered by counting the page's own events
 * as the mouse suite does. It is armed from a plugin's `beforeAction` with a
 * long, jitter-free pre-press beat, so the shift lands mid-reach by a wide
 * margin rather than by the speed of the machine.
 */

/** A phone-shaped touch context, spelled out so it reads the same on every Playwright. */
const PHONE: BrowserContextOptions = {
  viewport: { width: 390, height: 664 },
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 1,
};

const DESKTOP: BrowserContextOptions = { viewport: { width: 800, height: 600 } };

const VIEWPORT_META = '<meta name="viewport" content="width=device-width, initial-scale=1">';

/** Everything the page receives, in order, as `type` or `type:pointerType`. */
const TRACK = `
  window.events = [];
  window.hits = [];
  window.touches = [];
  for (const type of ['touchstart','touchmove','touchend','pointerdown','pointermove','pointerup',
    'pointerover','mouseover','mousemove','mousedown','mouseup','click','dblclick','contextmenu','wheel']) {
    document.addEventListener(type, (e) => {
      window.events.push(e.pointerType ? type + ':' + e.pointerType : type);
      if (type === 'click') window.hits.push(e.target.id || e.target.tagName);
      if (type === 'touchstart') window.touches.push({ x: e.touches[0].clientX, y: e.touches[0].clientY });
    }, { capture: true, passive: true });
  }
`;

const BUTTONS = `<head>${VIEWPORT_META}</head><body style="margin:0">
  <button id="save" style="position:absolute;left:40px;top:120px;width:200px;height:60px">Save</button>
  <button id="other" style="position:absolute;left:60px;top:420px;width:200px;height:60px">Other</button>
  <script>${TRACK}</script>
</body>`;

const COVERED = `<head>${VIEWPORT_META}</head><body style="margin:0">
  <button id="buy" style="position:absolute;left:40px;top:200px;width:200px;height:60px">Buy</button>
  <div id="overlay" style="position:fixed;inset:0;background:rgba(0,0,0,.4)"></div>
  <script>${TRACK}</script>
</body>`;

const DISABLED = `<head>${VIEWPORT_META}</head><body style="margin:0">
  <button id="submit" disabled style="position:absolute;left:40px;top:200px;width:200px;height:60px">Submit</button>
  <script>${TRACK}</script>
</body>`;

// When armed, the block above grows by one row: Save drops 60px and Delete
// slides into the exact box Save was measured at.
const SHIFTING = `<head>${VIEWPORT_META}</head><body style="margin:0">
  <div id="top" style="height:240px"></div>
  <button id="delete" style="display:block;margin:0;width:240px;height:60px">Delete account</button>
  <button id="save" style="display:block;margin:0;width:240px;height:60px">Save</button>
  <script>${TRACK}
    window.armShift = () => setTimeout(() => { document.getElementById('top').style.height = '300px'; }, 400);
  </script>
</body>`;

const TALL = `<head>${VIEWPORT_META}</head><body style="margin:0">
  <div style="height:2400px;background:linear-gradient(#fff,#ddd)"></div>
  <button id="far" style="display:block;width:200px;height:60px">Far</button>
  <div style="height:800px"></div>
  <script>${TRACK}</script>
</body>`;

// A handle that follows pointer events, as touch drag libraries do.
const DRAGGABLE = `<head>${VIEWPORT_META}</head><body style="margin:0">
  <div id="handle" style="position:absolute;left:40px;top:100px;width:80px;height:80px;background:teal;touch-action:none"></div>
  <div id="slot" style="position:absolute;left:200px;top:400px;width:100px;height:100px;outline:1px dashed #999"></div>
  <script>${TRACK}
    const h = document.getElementById('handle');
    let grab = null;
    h.addEventListener('pointerdown', (e) => { grab = { dx: e.clientX - h.offsetLeft, dy: e.clientY - h.offsetTop, type: e.pointerType }; h.setPointerCapture(e.pointerId); });
    h.addEventListener('pointermove', (e) => { if (grab) { h.style.left = (e.clientX - grab.dx) + 'px'; h.style.top = (e.clientY - grab.dy) + 'px'; } });
    h.addEventListener('pointerup', () => { window.dropped = grab && grab.type; grab = null; });
  </script>
</body>`;

/**
 * The events that mean input reached the page. Boundary events (`pointerover`,
 * `mouseover`) are left out: on CI, Chromium 131 (the Playwright 1.49 floor)
 * was seen firing a pair with no move, press or click around them — the
 * browser updating hover state, not input that anything dispatched.
 */
const inputs = (events: string[]) => events.filter((e) => !/^(pointer|mouse)over/.test(e));

/**
 * For a test that expects no input at all. The same Chromium was seen making up
 * a mouse move as well, which looks like one of ours. It does so at random, and
 * ours would be there every time.
 */
const UNLESS_EVERY_TIME = { retry: 2 };

/** How close a swipe lands — the tolerance the README promises. */
const NUDGE_PX = 2;

interface Session {
  readonly page: Page;
  readonly human: Human;
  readonly results: ActionResult[];
  readonly events: () => Promise<string[]>;
  readonly hits: () => Promise<string[]>;
}

describe('the touch pointer (integration)', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    await browser?.close();
  });

  const open = async (
    html: string,
    options: CreateHumanOptions = {},
    contextOptions: BrowserContextOptions = PHONE,
    plugins: HumanPlugin[] = [],
  ): Promise<Session> => {
    const context = await browser.newContext(contextOptions);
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
      speed: 'fast',
      seed: 'touch',
      cursor: false,
      ...options,
      plugins: [spy, ...plugins, ...(options.plugins ?? [])],
    });
    return {
      page,
      human,
      results,
      events: () => page.evaluate(() => (window as unknown as { events: string[] }).events),
      hits: () => page.evaluate(() => (window as unknown as { hits: string[] }).hits),
    };
  };

  describe('choosing the pointer', () => {
    it("is a finger on a context created with hasTouch, with pointer: 'auto'", async () => {
      const { human } = await open(BUTTONS);
      expect(human.pointer).toBe('touch');
    });

    it('is a cursor on a desktop context', async () => {
      const { human } = await open(BUTTONS, {}, DESKTOP);
      expect(human.pointer).toBe('mouse');
    });

    it("refuses pointer: 'touch' on a context without hasTouch, and says why", async () => {
      const context = await browser.newContext(DESKTOP);
      const page = await context.newPage();
      await expect(createHuman(page, { pointer: 'touch' })).rejects.toThrow(/hasTouch: true/);
      await context.close();
    });

    it('is not fooled by a page that claims touch on a context that has none', async () => {
      // What a touchscreen laptop looks like from inside the page: touch
      // points and a coarse pointer, on a context Playwright will not tap in.
      const context = await browser.newContext(DESKTOP);
      await context.addInitScript(() => {
        Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 5 });
        const real = window.matchMedia.bind(window);
        window.matchMedia = (query: string) =>
          query.includes('coarse')
            ? ({ ...real(query), matches: true } as MediaQueryList)
            : real(query);
      });
      const page = await context.newPage();
      await page.setContent(BUTTONS);
      const human = await createHuman(page, { speed: 'fast', cursor: false });
      expect(human.pointer).toBe('mouse');
      await human.click('#save');
      expect(await page.evaluate(() => (window as unknown as { hits: string[] }).hits)).toEqual([
        'save',
      ]);
      await context.close();
    });

    it("keeps today's mouse behavior on a touch context with pointer: 'mouse'", async () => {
      const { human, events } = await open(BUTTONS, { pointer: 'mouse' });
      expect(human.pointer).toBe('mouse');
      await human.hover('#save');
      expect(await events()).toContain('mousemove');
      expect(await events()).not.toContain('touchstart');
    });
  });

  for (const speed of ['fast', 'instant'] as const) {
    describe(`a tap (speed: ${speed})`, () => {
      it('is a touch, then the click a phone delivers, with no cursor trail before it', async () => {
        const { human, events, hits } = await open(BUTTONS, { speed });
        await human.click('#save');
        const seen = await events();
        const touchAt = seen.indexOf('touchstart');
        expect(touchAt).toBeGreaterThanOrEqual(0);
        // Nothing reached the page before the finger did.
        expect(seen.slice(0, touchAt).filter((e) => e.includes('move'))).toEqual([]);
        expect(seen).toContain('pointerdown:touch');
        expect(seen).toContain('click:touch');
        expect(await hits()).toEqual(['save']);
      });

      it('refuses a covered target, as a plain Playwright tap does', async () => {
        const { human, hits } = await open(COVERED, { speed });
        await expect(human.click('#buy')).rejects.toThrow(/intercepts pointer events/);
        expect(await hits()).toEqual([]);
      });

      it('refuses a disabled target, as a plain Playwright tap does', async () => {
        const { human, hits } = await open(DISABLED, { speed });
        await expect(human.click('#submit')).rejects.toThrow(/not enabled/);
        expect(await hits()).toEqual([]);
      });

      it('focuses a field with a tap before typing into it', async () => {
        const { page, human, events } = await open(
          `<head>${VIEWPORT_META}</head><body><input id="name" style="margin:100px 20px;width:200px"><script>${TRACK}</script></body>`,
          { speed },
        );
        await human.type('#name', 'Ana');
        expect(await page.inputValue('#name')).toBe('Ana');
        expect(await events()).toContain('touchstart');
      });

      it('ticks a checkbox with a tap', async () => {
        const { page, human, events } = await open(
          `<head>${VIEWPORT_META}</head><body><input id="ok" type="checkbox" style="margin:100px 20px;width:30px;height:30px"><script>${TRACK}</script></body>`,
          { speed },
        );
        await human.check('#ok');
        expect(await page.isChecked('#ok')).toBe(true);
        expect(await events()).toContain('click:touch');
      });

      it('dispatches nothing on hover — a touch screen has none', UNLESS_EVERY_TIME, async () => {
        const { human, events } = await open(BUTTONS, { speed });
        await human.hover('#other');
        expect(inputs(await events())).toEqual([]);
      });
    });
  }

  describe('a target that moves during the reach', () => {
    it('is followed, and the shift is reported', async () => {
      const arm: HumanPlugin = {
        name: 'arm-shift',
        beforeAction: async () => {
          await session.page.evaluate(() =>
            (window as unknown as { armShift: () => void }).armShift(),
          );
        },
      };
      // A long, exact pre-press beat, and a shift in the middle of it: 400ms
      // after the action starts, which is time enough for a slow machine to
      // have measured the target before.
      const session: Session = await open(
        SHIFTING,
        {
          speed: 'human',
          personality: { extends: 'precise', dwell: { preClickMs: 800, preClickJitter: 0 } },
        },
        PHONE,
        [arm],
      );
      await session.human.click('#save');
      expect(await session.hits()).toEqual(['save']);
      expect(session.results.at(-1)?.targetShifts).toEqual([{ dx: 0, dy: 60 }]);
    });
  });

  describe('scrolling', () => {
    it('is a swipe: touch events, no wheel, and the target ends in view', async () => {
      const { page, human, events } = await open(TALL);
      await human.scroll('#far');
      const seen = await events();
      expect(seen).toContain('touchmove');
      expect(seen).not.toContain('wheel');
      const box = await page.locator('#far').boundingBox();
      expect(box).not.toBeNull();
      expect(box?.y ?? -99).toBeGreaterThanOrEqual(-NUDGE_PX);
      expect((box?.y ?? 9999) + (box?.height ?? 0)).toBeLessThanOrEqual(664 + NUDGE_PX);
    });

    it('ends where it was asked to, within a couple of pixels', async () => {
      const { page, human } = await open(TALL);
      await human.scroll({ to: 1200 }, { overshoot: false });
      const y = await page.evaluate(() => window.scrollY);
      expect(Math.abs(y - 1200)).toBeLessThanOrEqual(NUDGE_PX);
    });
  });

  describe('other gestures', () => {
    it('drags with a finger: pointer events of type touch move the handle onto the drop', async () => {
      const { page, human } = await open(DRAGGABLE);
      await human.drag('#handle', '#slot');
      expect(await page.evaluate(() => (window as unknown as { dropped: string }).dropped)).toBe(
        'touch',
      );
      const handle = await page.locator('#handle').boundingBox();
      const slot = await page.locator('#slot').boundingBox();
      const center = (b: { x: number; y: number; width: number; height: number } | null) =>
        b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : { x: 0, y: 0 };
      // The handle's grab point follows the finger to the slot's aim point.
      expect(Math.abs(center(handle).x - center(slot).x)).toBeLessThan(60);
      expect(Math.abs(center(handle).y - center(slot).y)).toBeLessThan(60);
    });

    it('turns doubleClick into a double tap the page sees as one dblclick', async () => {
      const { human, events } = await open(BUTTONS);
      await human.doubleClick('#save');
      const seen = await events();
      expect(seen.filter((e) => e === 'touchstart')).toHaveLength(2);
      expect(seen.filter((e) => e === 'dblclick')).toHaveLength(1);
    });

    it('sends rightClick as the context-menu click Playwright would — an emulated long press opens no menu', async () => {
      const { human, events } = await open(BUTTONS);
      await human.rightClick('#save');
      expect((await events()).some((e) => e.startsWith('contextmenu'))).toBe(true);
    });
  });

  describe('a drag that does not go to plan', () => {
    const CARD = (more = '') =>
      `<a id="card" href="#opened" style="position:absolute;left:40px;top:100px;width:90px;height:80px;background:#ccc;touch-action:none" ${more}>card</a>`;
    const ZONE = (top: number, text = 'zone') =>
      `<div id="zone" style="position:absolute;left:200px;top:${top}px;width:120px;height:80px;background:#ccd">${text}</div>`;
    const page = (body: string) =>
      `<head>${VIEWPORT_META}</head><body style="margin:0">${body}<script>${TRACK}
        window.ended = [];
        for (const type of ['touchend', 'touchcancel']) {
          addEventListener(type, (e) => {
            const t = e.changedTouches[0];
            const under = document.elementsFromPoint(t.clientX, t.clientY).some((el) => el.id === 'zone');
            window.ended.push(type + ':' + (under ? 'zone' : 'elsewhere'));
          }, true);
        }
      </script></body>`;
    const ended = (session: Session) => session.page.evaluate('window.ended');

    for (const speed of ['fast', 'instant'] as const) {
      it(`drops on a target that changes its name once something is held (speed: ${speed})`, async () => {
        const session = await open(
          page(`${CARD()}${ZONE(400, 'Drag here')}
            <script>card.addEventListener('touchstart', () => { zone.textContent = 'Drop'; });</script>`),
          { speed },
        );
        await session.human.drag('#card', session.page.getByText('Drag here'));
        expect(await ended(session)).toEqual(['touchend:zone']);
      });

      it(`cancels the touch, instead of tapping the source, when it cannot go on (speed: ${speed})`, async () => {
        const session = await open(
          page(`${CARD()}${ZONE(400)}
            <script>card.addEventListener('touchstart', () => { zone.style.top = '3000px'; });</script>`),
          { speed },
        );
        await expect(session.human.drag('#card', '#zone')).rejects.toThrow(/Cannot drag/);
        // The browser does not wait for the page to hear of a cancelled touch.
        await expect.poll(() => ended(session)).toEqual(['touchcancel:elsewhere']);
        expect(await session.hits()).toEqual([]);
        expect(session.page.url()).not.toContain('#opened');
        // And the finger is off the glass: the next tap is a tap.
        await session.human.click('#card');
        expect(await session.hits()).toEqual(['card']);
      });

      it(`shows both ends before grabbing (speed: ${speed})`, async () => {
        const session = await open(page(`<div style="height:2000px"></div>${CARD()}${ZONE(620)}`), {
          speed,
        });
        await session.human.drag('#card', '#zone');
        expect((await ended(session)) as string[]).toContain('touchend:zone');
      });

      it(
        `says so before touching anything when they cannot both be shown (speed: ${speed})`,
        UNLESS_EVERY_TIME,
        async () => {
          const session = await open(
            page(`<div style="height:3000px"></div>${CARD()}${ZONE(2000)}`),
            { speed },
          );
          await expect(session.human.drag('#card', '#zone')).rejects.toThrow(/fit on the screen/);
          expect(inputs(await session.events())).toEqual([]);
        },
      );

      it(`puts the finger down once, with no trial before it (speed: ${speed})`, async () => {
        const session = await open(BUTTONS, { speed });
        // Counted by a listener that is there before anybody else's.
        await session.page.addInitScript(() => {
          const counter = window as unknown as { downs: number };
          counter.downs = 0;
          window.addEventListener('touchstart', () => void counter.downs++, true);
        });
        const html = page(`${CARD()}${ZONE(400)}`);
        await session.page.goto(`data:text/html,${encodeURIComponent(html)}`);
        await session.human.drag('#card', '#zone');
        expect(await session.page.evaluate('window.downs')).toBe(1);
      });
    }

    it('refuses to grab a covered source', UNLESS_EVERY_TIME, async () => {
      const session = await open(
        page(`${CARD()}${ZONE(400)}<div style="position:fixed;inset:0"></div>`),
      );
      await expect(session.human.drag('#card', '#zone')).rejects.toThrow(
        /intercepts pointer events/,
      );
      expect(inputs(await session.events())).toEqual([]);
    });

    it('refuses to grab a source in a frame that the page has covered', async () => {
      const session = await open(
        page(
          '<iframe id="f" style="border:0;width:390px;height:600px"></iframe><div style="position:fixed;inset:0"></div>',
        ),
      );
      const frame = session.page.frames()[1];
      if (!frame) throw new Error('iframe did not attach');
      await frame.setContent(page(`${CARD()}${ZONE(400)}`));
      const inside = session.page.frameLocator('#f');
      await expect(
        session.human.drag(inside.locator('#card'), inside.locator('#zone')),
      ).rejects.toThrow(/intercepts pointer events/);
    });
  });

  describe('on a page laid out wider than the phone', () => {
    // No viewport meta tag: laid out at 980px and zoomed out to fit in 390.
    const WIDE = (body: string) =>
      `<body style="margin:0;height:4000px">${body}<script>${TRACK}
        window.path = [];
        addEventListener('touchmove', (e) => window.path.push(e.touches[0].clientX), true);
      </script></body>`;

    it('taps what is on screen without scrolling to it first', async () => {
      const { human, events, hits } = await open(
        WIDE(
          '<button id="low" style="position:absolute;left:700px;top:1300px;width:200px;height:80px">Low</button>',
        ),
      );
      await human.click('#low');
      expect(await hits()).toEqual(['low']);
      expect(await events()).not.toContain('touchmove');
    });

    it('slides across the whole width instead of stopping at the size of the phone', async () => {
      const { page, human } = await open(
        WIDE(`<div id="a" style="position:absolute;left:60px;top:300px;width:120px;height:120px;background:#ccc;touch-action:none"></div>
          <div id="b" style="position:absolute;left:760px;top:300px;width:120px;height:120px;background:#ccd"></div>`),
      );
      await human.drag('#a', '#b');
      const path = (await page.evaluate('window.path')) as number[];
      const steps = path.slice(1).map((x, i) => Math.abs(x - (path[i] ?? x)));
      expect(Math.max(...path)).toBeGreaterThan(760);
      expect(Math.max(...steps)).toBeLessThan(200);
    });
  });

  it('takes the time to get there on move, and that plus a beat on hover', async () => {
    const { human } = await open(BUTTONS, {
      speed: 'human',
      personality: {
        extends: 'precise',
        mouse: { travelTimeMs: 1000, travelTimeJitter: 0 },
        dwell: { preClickMs: 400, preClickJitter: 0 },
      },
    });
    const timed = async (action: () => Promise<void>) => {
      const started = Date.now();
      await action();
      return Date.now() - started;
    };
    // A busy machine only ever adds time, so the shortest is the closest.
    const moves: number[] = [];
    for (let round = 0; round < 3; round++) {
      await human.move('#save');
      moves.push(await timed(() => human.move('#other')));
    }
    const moving = Math.min(...moves);
    const hovering = await timed(() => human.hover('#save'));
    // The two buttons are 300px apart, at a second for every thousand.
    expect(moving).toBeGreaterThan(200);
    expect(hovering).toBeGreaterThan(moving + 200);
  });

  describe('the overlay', () => {
    it('draws a contact point where the finger lands, and no arrow', async () => {
      const { page, human } = await open(BUTTONS, { cursor: true });
      const arrow = page.locator('[data-humanjs-cursor]');
      const contact = page.locator('[data-humanjs-touch]');
      await expect.poll(() => arrow.count()).toBe(1);
      expect(await arrow.evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
      await human.click('#save');
      expect(Number(await contact.evaluate((el) => getComputedStyle(el).opacity))).toBeGreaterThan(
        0,
      );
      expect(await arrow.evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
    });
  });

  it('taps the same spots on every run with the same seed', async () => {
    const taps = async () => {
      const { page, human } = await open(BUTTONS, { seed: 'repeat-me' });
      await human.click('#save');
      await human.click('#other');
      return page.evaluate(() => (window as unknown as { touches: unknown[] }).touches);
    };
    const first = await taps();
    expect(first).toHaveLength(2);
    expect(await taps()).toEqual(first);
  });
});
