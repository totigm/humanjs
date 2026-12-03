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
    window.armShift = () => setTimeout(() => { document.getElementById('top').style.height = '300px'; }, 120);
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
 * How close a swipe is held to landing. Current Chromium lands within 2px;
 * Chromium 131 (the Playwright 1.49 floor) adds a little noise to each
 * stroke, so the last few-pixel correction can stop a pixel or two wide.
 */
const NUDGE_PX = 4;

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
        // Instant typing is Playwright's fill, with no focusing press at all —
        // the same on a mouse. Humanized, the focusing press is a tap.
        const seen = await events();
        if (speed === 'instant')
          expect(inputs(seen).filter((e) => e.includes('mouse'))).toEqual([]);
        else expect(seen).toContain('touchstart');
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

      it('dispatches nothing on hover — a touch screen has none', async () => {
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
      // A long, exact pre-press beat: the shift (120ms after the action
      // starts) always lands between the first measurement and the press.
      const session: Session = await open(
        SHIFTING,
        {
          speed: 'human',
          personality: { extends: 'precise', dwell: { preClickMs: 500, preClickJitter: 0 } },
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
