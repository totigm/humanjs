import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type CreateHumanOptions, createHuman, type Human, type Speed } from '../index';

/**
 * Real-browser tests for where a scroll ends. A mocked page scrolls by
 * whatever it is told to; the question here is what a real one does with the
 * same input — clamp it at an edge, give it to another scroller, animate it —
 * and whether the scroll still ends where it said it would.
 */

const VIEWPORT = { width: 800, height: 600 };
const PAGE_HEIGHT = 4000;
const PAGE_MAX = PAGE_HEIGHT - VIEWPORT.height;

const rows = (count: number, prefix = 'row') =>
  Array.from(
    { length: count },
    (_, i) => `<div class="row" data-id="${i}" style="height:40px">${prefix} ${i}</div>`,
  ).join('');

/** A 4000px page with a 300px-tall list (40 rows, 1600px) near the top. */
const PAGE = `<!doctype html><body style="margin:0;height:${PAGE_HEIGHT}px;position:relative">
  <div id="list" style="position:absolute;left:100px;top:100px;width:400px;height:300px;overflow-y:auto">${rows(40)}</div>
  <div id="pricing" style="position:absolute;top:1500px;height:100px;width:300px">Pricing</div>
  <div id="hidden" style="display:none">Hidden</div>
  <div class="twin" style="position:absolute;top:2000px">one</div>
  <div class="twin" style="position:absolute;top:2100px">two</div>
</body>`;
const LIST_MAX = 40 * 40 - 300;

describe('scroll (integration)', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => {
    await browser?.close();
  });
  afterEach(async () => {
    await page?.context().close();
  });

  const open = async (html: string, options: CreateHumanOptions = {}): Promise<Human> => {
    const context = await browser.newContext({ viewport: VIEWPORT });
    page = await context.newPage();
    page.setDefaultTimeout(1500); // the refusals below wait this long, by design
    await page.setContent(html);
    return createHuman(page, { personality: 'fast', seed: 'scroll', speed: 'fast', ...options });
  };
  const pageY = () => page.evaluate(() => window.scrollY);
  const listY = (selector = '#list') =>
    page.locator(selector).evaluate((element) => element.scrollTop);
  /** Where the element's top edge is, relative to the top of its scroller's content area. */
  const topInList = (selector: string) =>
    page.locator(selector).evaluate((element) => {
      const list = element.closest('#list') as HTMLElement;
      return (
        element.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientTop
      );
    });

  describe('an overshoot stays inside what can be scrolled', () => {
    it('lands on the bottom and the top of the page', async () => {
      const human = await open(PAGE);
      const down = await human.scroll('end', { overshoot: true });
      expect(await pageY()).toBe(PAGE_MAX);
      expect(down.to).toBe(PAGE_MAX);

      const up = await human.scroll('top', { overshoot: true });
      expect(await pageY()).toBe(0);
      expect(up.to).toBe(0);
    });

    it('lands on the bottom of a container', async () => {
      const human = await open(PAGE);
      const result = await human.scroll('end', { within: '#list', overshoot: true });
      expect(await listY()).toBe(LIST_MAX);
      expect(result.to).toBe(LIST_MAX);
    });

    it('still overshoots where there is room', async () => {
      const human = await open(PAGE);
      await page.evaluate(() => {
        const seen = window as unknown as { furthest: number };
        seen.furthest = 0;
        window.addEventListener('scroll', () => {
          seen.furthest = Math.max(seen.furthest, window.scrollY);
        });
      });
      await human.scroll({ to: 1000 }, { overshoot: true });
      expect(await pageY()).toBe(1000);
      const furthest = await page.evaluate(
        () => (window as unknown as { furthest: number }).furthest,
      );
      expect(furthest).toBeGreaterThan(1050);
    });
  });

  describe('a page scroll moves the page, whatever is under the cursor', () => {
    it('is not taken by a list the cursor is resting on', async () => {
      const human = await open(PAGE);
      await human.click('[data-id="2"]');
      const result = await human.scroll({ by: 700 });
      expect(await pageY()).toBe(700);
      expect(await listY()).toBe(0);
      expect(result.to).toBe(700);
    });

    it('is not taken by the container of the scroll before it', async () => {
      const human = await open(PAGE);
      await human.scroll({ by: 200 }, { within: '#list' });
      const result = await human.scroll('end');
      expect(await pageY()).toBe(PAGE_MAX);
      expect(await listY()).toBe(200);
      expect(result.to).toBe(PAGE_MAX);
    });

    it('is not taken by an iframe', async () => {
      const human = await open(`<!doctype html><body style="margin:0;height:4000px">
        <iframe style="position:absolute;left:0;top:0;width:800px;height:600px;border:0"
          srcdoc="<body style='margin:0;height:3000px'>embedded</body>"></iframe></body>`);
      await human.move({ x: 300, y: 300 });
      await human.scroll({ by: 900 });
      expect(await pageY()).toBe(900);
      expect(await page.frames()[1]?.evaluate(() => window.scrollY)).toBe(0);
    });

    it('is not taken by a list that scrolls in under the cursor', async () => {
      const human = await open(PAGE.replace('top:100px', 'top:900px'));
      await human.move({ x: 300, y: 300 });
      await human.scroll({ to: 2500 }, { overshoot: true });
      expect(await pageY()).toBe(2500);
      expect(await listY()).toBe(0);
    });

    it('still turns the wheel when nothing is in the way', async () => {
      const human = await open(PAGE);
      await page.evaluate(() => {
        const seen = window as unknown as { wheels: number };
        seen.wheels = 0;
        window.addEventListener('wheel', () => {
          seen.wheels += 1;
        });
      });
      await human.move({ x: 700, y: 500 });
      await human.scroll({ by: 700 });
      expect(
        await page.evaluate(() => (window as unknown as { wheels: number }).wheels),
      ).toBeGreaterThan(5);
    });
  });

  describe('an element inside a container is found through its locator', () => {
    for (const speed of ['fast', 'instant'] as const satisfies readonly Speed[]) {
      it(`takes a selector with quotes in it (${speed})`, async () => {
        const human = await open(PAGE, { speed });
        await human.scroll('[data-id="20"]', { within: '#list' });
        expect(await topInList('[data-id="20"]')).toBe(0);
      });

      it(`takes a role or text locator (${speed})`, async () => {
        const human = await open(PAGE, { speed });
        await human.scroll(page.getByText('row 25', { exact: true }), { within: '#list' });
        expect(await topInList('[data-id="25"]')).toBe(0);
        await human.scroll('text="row 10"', { within: '#list' });
        expect(await topInList('[data-id="10"]')).toBe(0);
      });
    }

    it('takes a selector that starts at the container or above it', async () => {
      const human = await open(PAGE, { speed: 'instant' });
      for (const [i, selector] of [
        '#list .row:nth-child(26)',
        'body > #list > :nth-child(6)',
        'html .row:nth-child(16)',
        '#list >> text="row 20"',
        '.row >> nth=10',
      ].entries()) {
        await human.scroll(selector, { within: '#list' });
        const row = [25, 5, 15, 20, 10][i];
        expect(await topInList(`[data-id="${row}"]`), selector).toBe(0);
      }
    });

    it('takes a selector for a container in a frame', async () => {
      const human = await open(
        `<iframe style="width:600px;height:500px" srcdoc='${PAGE.replaceAll("'", '')}'></iframe>`,
      );
      const list = page.frameLocator('iframe').locator('#list');
      await human.scroll('[data-id="20"]', { within: list });
      expect(await list.evaluate((element) => element.scrollTop)).toBe(800);
    });

    it('looks for a selector inside the container only', async () => {
      const human = await open(
        PAGE.replace('<div id="list"', '<div class="row" data-id="12">decoy</div><div id="list"'),
      );
      await human.scroll('[data-id="12"]', { within: '#list' });
      expect(await topInList('#list [data-id="12"]')).toBe(0);
    });

    it('aligns to the inside of a container with a border', async () => {
      const human = await open(
        PAGE.replace('overflow-y:auto', 'overflow-y:auto;border:12px solid'),
      );
      await human.scroll('[data-id="20"]', { within: '#list' });
      expect(await topInList('[data-id="20"]')).toBe(0);
    });

    it('refuses an element that is not in the container', async () => {
      const human = await open(PAGE);
      await expect(human.scroll(page.locator('#pricing'), { within: '#list' })).rejects.toThrow(
        /not inside/,
      );
      expect(await listY()).toBe(0);
    });
  });

  describe('a target that is not there', () => {
    it('fails with the error Playwright gives', async () => {
      const human = await open(PAGE);
      await expect(human.scroll('#typo')).rejects.toThrow(/Timeout 1500ms exceeded/);
      await expect(human.scroll('#typo', { within: '#list' })).rejects.toThrow(/Timeout 1500ms/);
      await expect(human.scroll('end', { within: '#typo' })).rejects.toThrow(/Timeout 1500ms/);
      expect(await pageY()).toBe(0);
    });

    it('fails when the selector matches more than one element', async () => {
      const human = await open(PAGE);
      await expect(human.scroll('.twin')).rejects.toThrow(/strict mode violation/);
      await expect(human.scroll('.row', { within: '#list' })).rejects.toThrow(
        /strict mode violation/,
      );
      await expect(human.scroll('end', { within: '.twin' })).rejects.toThrow(
        /strict mode violation/,
      );
    });

    it('stays put for an element that is attached and has no box', async () => {
      const human = await open(PAGE);
      await human.scroll({ to: 300 });
      const result = await human.scroll('#hidden');
      expect(result).toMatchObject({ from: 300, to: 300, distance: 0 });
      expect(await pageY()).toBe(300);
    });
  });

  describe('pages that move on their own', () => {
    for (const speed of ['fast', 'instant'] as const satisfies readonly Speed[]) {
      it(`has arrived when it returns, with scroll-behavior: smooth (${speed})`, async () => {
        const human = await open(`<style>html, #list { scroll-behavior: smooth }</style>${PAGE}`, {
          speed,
        });
        const inList = await human.scroll({ to: 800 }, { within: '#list' });
        expect(await listY()).toBe(800);
        expect(inList.to).toBe(800);
        const onPage = await human.scroll('#pricing');
        expect(await pageY()).toBe(1500);
        expect(onPage.to).toBe(1500);
      });

      it(`brings a snapping carousel to the slide asked for (${speed})`, async () => {
        const slides = Array.from(
          { length: 6 },
          (_, i) =>
            `<div id="s${i}" style="flex:0 0 400px;height:200px;scroll-snap-align:start">${i}</div>`,
        ).join('');
        const human = await open(
          `<div id="carousel" style="display:flex;width:400px;overflow-x:auto;scroll-snap-type:x mandatory">${slides}</div>`,
          { speed },
        );
        const result = await human.scroll('#s3', { within: '#carousel', axis: 'x' });
        expect(await page.locator('#carousel').evaluate((element) => element.scrollLeft)).toBe(
          1200,
        );
        expect(result.to).toBe(1200);
      });

      it(`reports where it landed, not where it aimed (${speed})`, async () => {
        const slides = Array.from(
          { length: 6 },
          () => '<div style="flex:0 0 400px;height:200px;scroll-snap-align:start"></div>',
        ).join('');
        const human = await open(
          `<div id="carousel" style="display:flex;width:400px;overflow-x:auto;scroll-snap-type:x mandatory">${slides}</div>`,
          { speed },
        );
        const result = await human.scroll({ to: 900 }, { within: '#carousel', axis: 'x' });
        expect(result).toMatchObject({ from: 0, to: 800, distance: 800 });
      });
    }

    it('follows an element that content loading above it pushed down', async () => {
      const human = await open(`<!doctype html><body style="margin:0">
        <div id="late" style="height:0"></div><div style="height:2000px"></div>
        <h2 id="goal" style="margin:0;height:50px">Goal</h2><div style="height:3000px"></div>
        <script>
          addEventListener('scroll', () => {
            if (scrollY > 600) document.getElementById('late').style.height = '500px';
          });
        </script></body>`);
      const result = await human.scroll('#goal');
      const box = await page.locator('#goal').boundingBox();
      expect(box?.y).toBe(0);
      expect(result.to).toBe(2500);
    });

    it('does not chase a feed that grows as it is scrolled', async () => {
      const human =
        await open(`<!doctype html><body style="margin:0"><div id="feed" style="height:2000px"></div>
        <script>
          addEventListener('scroll', () => {
            if (scrollY + innerHeight > document.body.scrollHeight - 50)
              document.getElementById('feed').style.height = document.body.scrollHeight + 1000 + 'px';
          });
        </script></body>`);
      const result = await human.scroll('end');
      expect(result.to).toBe(1400);
      expect(await pageY()).toBe(1400);
    });

    it('leaves an element that is pinned to the screen where it is', async () => {
      const human = await open(
        PAGE.replace(
          'id="pricing" style="position:absolute;top:1500px',
          'id="pricing" style="position:fixed;top:200px',
        ),
      );
      const result = await human.scroll('#pricing');
      expect(result.to).toBe(200);
    });
  });

  describe('a distance that is not one', () => {
    for (const speed of ['fast', 'instant'] as const satisfies readonly Speed[]) {
      it(`fails and names the option (${speed})`, async () => {
        const human = await open(PAGE, { speed });
        await human.scroll({ to: 300 });
        await expect(human.scroll({ by: Number.NaN })).rejects.toThrow(/`by`.*not NaN/);
        await expect(human.scroll({ to: Number.NaN })).rejects.toThrow(/`to`.*not NaN/);
        await expect(
          human.scroll({ by: undefined as unknown as number }, { within: '#list' }),
        ).rejects.toThrow(/`by`.*not undefined/);
        expect(await pageY()).toBe(300);
      });

      it(`goes as far as there is for an infinite one (${speed})`, async () => {
        const human = await open(PAGE, { speed });
        const down = await human.scroll({ to: Number.POSITIVE_INFINITY });
        expect(down.to).toBe(PAGE_MAX);
        const up = await human.scroll({ by: Number.NEGATIVE_INFINITY });
        expect(up.to).toBe(0);
      });
    }
  });

  describe('pages that scroll in another way', () => {
    /** Counts the wheel events the page gets. */
    const COUNT_WHEELS =
      '<script>window.wheels = 0; addEventListener("wheel", () => { window.wheels++; });</script>';
    const wheels = () => page.evaluate('window.wheels') as Promise<number>;
    const bodyY = () => page.evaluate(() => document.body.scrollTop);

    for (const speed of ['fast', 'instant'] as const satisfies readonly Speed[]) {
      it(`moves the body where that is what scrolls (${speed})`, async () => {
        const human = await open(
          `<!doctype html><style>
            html { height: 100%; overflow: hidden }
            body { height: 100%; overflow: auto; margin: 0 }
          </style><body><div style="height:1500px"></div>
          <h2 id="goal" style="margin:0;height:50px">Goal</h2><div style="height:2000px"></div>
          ${COUNT_WHEELS}</body>`,
          { speed },
        );
        expect(await human.scroll()).toMatchObject({ from: 0, to: 600, distance: 600 });
        expect(await bodyY()).toBe(600);
        expect(await human.scroll('#goal')).toMatchObject({ from: 600, to: 1500 });
        expect(await bodyY()).toBe(1500);
        expect(await human.scroll('end')).toMatchObject({ to: 2950 });
        expect(await human.scroll('top')).toMatchObject({ to: 0 });
        if (speed === 'fast') expect(await wheels()).toBeGreaterThan(5);
      });

      for (const locked of ['body', 'html']) {
        it(`stays where a page with a locked ${locked} stays (${speed})`, async () => {
          const human = await open(
            PAGE.replace('<body', `<style>${locked} { overflow: hidden }</style><body`) +
              COUNT_WHEELS,
            { speed },
          );
          await human.move({ x: 700, y: 500 });
          expect(await human.scroll({ by: 700 })).toMatchObject({ from: 0, to: 0, distance: 0 });
          // Over the list too, where the page is not moved with the wheel.
          await human.move({ x: 300, y: 250 });
          expect(await human.scroll('#pricing')).toMatchObject({ from: 0, to: 0, distance: 0 });
          expect(await pageY()).toBe(0);
          expect(await listY()).toBe(0);
          // For a page that listens to the wheel to move by its own means.
          if (speed === 'fast') expect(await wheels()).toBeGreaterThan(5);
        });
      }

      it(`is not stopped by a page that is locked sideways only (${speed})`, async () => {
        const locked = PAGE.replace(
          '<body',
          '<style>html, body { overflow-x: hidden }</style><body',
        );
        for (const html of [locked, locked.replace('<!doctype html>', '')]) {
          const human = await open(html, { speed });
          expect(await human.scroll({ by: 700 })).toMatchObject({ to: 700 });
          expect(await pageY()).toBe(700);
          await page.context().close();
        }
      });

      it(`goes up a thread that starts at the bottom (${speed})`, async () => {
        const human = await open(
          PAGE.replace(
            'overflow-y:auto',
            'overflow-y:auto;display:flex;flex-direction:column-reverse',
          ).replaceAll('style="height:40px"', 'style="flex:0 0 40px"'),
          { speed },
        );
        const within = '#list';
        expect(await human.scroll({ by: -300 }, { within })).toMatchObject({ from: 0, to: -300 });
        expect(await listY()).toBe(-300);
        expect(await human.scroll('top', { within })).toMatchObject({ to: -LIST_MAX });
        expect(await topInList('[data-id="39"]')).toBe(0);
        expect(await human.scroll('[data-id="20"]', { within })).toMatchObject({ to: -540 });
        expect(await topInList('[data-id="20"]')).toBe(0);
        expect(await human.scroll('end', { within, overshoot: true })).toMatchObject({ to: 0 });
        expect(await listY()).toBe(0);
      });

      it(`goes left where the content runs from right to left (${speed})`, async () => {
        const human = await open(
          `<!doctype html><body dir="rtl" style="margin:0"><div style="width:3000px;height:20px"></div>
          <div id="shelf" style="display:flex;width:400px;overflow-x:auto">${Array.from(
            { length: 6 },
            (_, i) => `<div id="s${i}" style="flex:0 0 200px;height:100px">${i}</div>`,
          ).join('')}</div></body>`,
          { speed },
        );
        expect(await human.scroll({ by: -500 }, { axis: 'x' })).toMatchObject({ to: -500 });
        await human.scroll('end', { axis: 'x' });
        const shelf = { within: '#shelf', axis: 'x' } as const;
        expect(await human.scroll('#s3', shelf)).toMatchObject({ from: 0, to: -400 });
        expect(await human.scroll('top', shelf)).toMatchObject({ to: -800 });
        expect(await human.scroll('end', shelf)).toMatchObject({ to: 0 });
      });
    }

    it('swipes a thread that starts at the bottom', async () => {
      const context = await browser.newContext({ viewport: VIEWPORT, hasTouch: true });
      page = await context.newPage();
      await page.setContent(
        PAGE.replace(
          'overflow-y:auto',
          'overflow-y:auto;display:flex;flex-direction:column-reverse',
        ).replaceAll('style="height:40px"', 'style="flex:0 0 40px"'),
      );
      const human = await createHuman(page, { personality: 'fast', seed: 'scroll', speed: 'fast' });
      expect(human.pointer).toBe('touch');
      const result = await human.scroll({ by: -400 }, { within: '#list' });
      expect(Math.abs((await listY()) + 400)).toBeLessThanOrEqual(2);
      expect(result.to).toBe(await listY());
    });
  });

  describe('the cursor during a container scroll', () => {
    it('walks to the container instead of appearing there', async () => {
      const human = await open(PAGE);
      await page.evaluate(() => {
        const seen = window as unknown as { moves: Array<[number, number]> };
        seen.moves = [];
        document.addEventListener('mousemove', (event) => {
          seen.moves.push([event.clientX, event.clientY]);
        });
      });
      await human.scroll({ by: 200 }, { within: '#list' });
      const moves = await page.evaluate(
        () => (window as unknown as { moves: Array<[number, number]> }).moves,
      );
      expect(moves.length).toBeGreaterThan(10);
      expect(moves.at(-1)).toEqual([300, 250]);
      expect(human.cursorPosition).toEqual({ x: 300, y: 250 });
    });

    it('rests on the part of the container that is on screen', async () => {
      const human = await open(PAGE.replace('top:100px', 'top:500px'));
      await human.scroll({ by: 200 }, { within: '#list' });
      expect(human.cursorPosition).toEqual({ x: 300, y: 550 });
    });
  });
});
