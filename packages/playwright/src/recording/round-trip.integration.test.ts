import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  blend,
  type CreateHumanOptions,
  createHuman,
  type Human,
  type Speed,
  type Timeline,
} from '../index';
import type { TimelineActionType } from './actions';
import { parseTimeline } from './parse';
import { replayTimeline } from './replay';

/**
 * What a recording is for: do something, write it to a file, read it back on a
 * fresh page, and end up in the same place. One row per action type, so a type
 * that records but does not replay fails here, and a type nobody thought about
 * does not compile.
 */

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const ORIGIN = 'http://app.test';

const PAGE = `<!doctype html><html><body style="margin:0;width:3000px;height:4000px">
  <button id="btn">Go</button>
  <button id="start" onclick="setTimeout(() => { late.textContent = 'late'; }, 250)">Start</button>
  <span id="late">early</span>
  <input id="name"><input id="filled" value="before">
  <input id="phone" oninput="value = value.replace(/^(\\d{3})(\\d+)$/, '($1) $2')">
  <input id="agree" type="checkbox"><input id="news" type="checkbox" checked>
  <select id="size"><option value="s">Small</option><option value="m">Medium</option></select>
  <select id="many" multiple><option>a</option><option>b</option><option>c</option></select>
  <input id="file" type="file" multiple>
  <p id="text">It is a truth universally acknowledged that a single page is easy to test.</p>
  <div id="knob" style="width:40px;height:40px;background:teal"></div>
  <div id="box" style="width:200px;height:120px;overflow:auto">
    <div style="width:900px;height:1500px;position:relative">
      <b id="deep" style="position:absolute;top:900px;left:0">deep</b>
    </div>
  </div>
  <p id="below" style="position:absolute;top:2500px;height:40px">Further down.</p>
  <script>
    const log = [];
    const note = (event) => log.push([event.type, event.target.id, event.key, event.detail].join(' '));
    for (const type of ['click', 'dblclick', 'contextmenu', 'mousedown', 'mouseup', 'change', 'keydown'])
      document.addEventListener(type, note, true);
    btn.addEventListener('mouseenter', () => { btn.dataset.hovered = 'yes'; });
    let pointer = null;
    document.addEventListener('mousemove', (e) => { pointer = [e.clientX, e.clientY]; }, true);
    sessionStorage.loads = Number(sessionStorage.loads ?? 0) + 1;
    const places = () => [scrollX, scrollY, box.scrollLeft, box.scrollTop];
    // A wheel event is dispatched before the page has finished scrolling for it.
    const settled = async (before) => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (String(before) !== String(places())) await settled(places());
    };
    window.readState = async () => (await settled(places()), {
      url: location.href,
      loads: sessionStorage.loads,
      log,
      pointer,
      late: late.textContent,
      hovered: btn.dataset.hovered,
      fields: [...document.querySelectorAll('input')].map((i) =>
        i.type === 'file' ? [...i.files].map((f) => f.name) : i.type === 'checkbox' ? i.checked : i.value),
      options: [...document.querySelectorAll('option')].map((o) => o.selected),
      selection: String(getSelection()),
      places: places(),
    });
  </script>
</body></html>`;

type Act = (human: Human, page: Page) => Promise<unknown>;

let files: string;

const ROWS: Record<Exclude<TimelineActionType, 'assert'>, Act> = {
  goto: (human) => human.goto(`${ORIGIN}/second?q=1`),
  click: (human) => human.click('#btn'),
  rightClick: (human) => human.rightClick('#btn'),
  doubleClick: (human) => human.doubleClick('#btn'),
  hover: (human) => human.hover('#btn'),
  move: (human) => human.move({ x: 311.5, y: 207.25 }),
  drag: (human) => human.drag('#knob', { x: 300, y: 260 }),
  type: (human) => human.type('#name', 'Ada Lovelace'),
  paste: (human) => human.paste('#name', 'pasted'),
  clear: (human) => human.clear('#filled'),
  check: (human) => human.check('#agree'),
  uncheck: (human) => human.uncheck('#news'),
  selectOption: (human) => human.selectOption('#size', { label: 'Medium' }),
  selectText: (human) => human.selectText('#text', { text: 'universally acknowledged' }),
  upload: (human) => human.upload('#file', [join(files, 'a.txt'), join(files, 'b.txt')]),
  press: async (human) => {
    await human.click('#name');
    await human.press('Enter');
  },
  read: (human) => human.read('#text'),
  scroll: (human) => human.scroll({ to: 700 }),
  sleep: async (human) => {
    await human.click('#start');
    await human.sleep(600);
  },
  reload: (human) => human.reload(),
  goBack: async (human) => {
    await human.goto(`${ORIGIN}/second`);
    await human.goBack();
  },
  goForward: async (human) => {
    await human.goto(`${ORIGIN}/second`);
    await human.goBack();
    await human.goForward();
  },
};

/** Options and target shapes that change where an action ends. */
const VARIANTS: Readonly<Record<string, Act>> = {
  'a scroll inside a container': (human) => human.scroll('end', { within: '#box' }),
  'a scroll inside a container given as a Locator': (human, page) =>
    human.scroll({ by: 300 }, { within: page.locator('#box') }),
  'a scroll to a Locator inside a container': (human, page) =>
    human.scroll(page.locator('#box').getByText('deep'), { within: page.locator('#box') }),
  'a horizontal scroll': (human) => human.scroll({ by: 400 }, { axis: 'x' }),
  'a scroll aligned to the centre': (human) => human.scroll('#below', { block: 'center' }),
  'a scroll to a Locator': (human, page) => human.scroll(page.getByText('Further down.')),
  'a scroll to infinity': (human) => human.scroll({ to: Number.POSITIVE_INFINITY }),
  'a read that scrolls first': (human) =>
    human.read('#below', { scrollIntoView: true, withMotion: false }),
  'several options': (human) => human.selectOption('#many', ['a', 'c']),
  'an option given as an element': async (human, page) => {
    await human.selectOption('#size', await page.$('#size option:last-child'));
  },
  'several options given as elements': async (human, page) => {
    await human.selectOption('#many', await page.$$('#many option:not(:first-child)'));
  },
  'a very small coordinate': (human) => human.move({ x: 200, y: 1e-7 }),
  'a click on a Locator': (human, page) => human.click(page.getByRole('button', { name: 'Go' })),
  'a drag between Locators': (human, page) =>
    human.drag(page.locator('#knob'), page.getByRole('button', { name: 'Go' })),
  'a field the page reformats': (human) => human.type('#phone', '5551234'),
};

describe('record, save, load, replay (integration)', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    files = await mkdtemp(join(tmpdir(), 'humanjs-round-trip-'));
    await writeFile(join(files, 'a.txt'), 'a');
    await writeFile(join(files, 'b.txt'), 'b');
  });

  afterAll(async () => {
    await browser?.close();
    await rm(files, { recursive: true, force: true });
  });

  async function onFreshPage<T>(run: (page: Page) => Promise<T>): Promise<T> {
    const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
    try {
      await context.route(`${ORIGIN}/**`, (route) =>
        route.fulfill({ contentType: 'text/html', body: PAGE }),
      );
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.goto(`${ORIGIN}/`);
      return await run(page);
    } finally {
      await context.close();
    }
  }

  const stateOf = (page: Page): Promise<unknown> => page.evaluate('readState()');

  /** Records `act`, sends the timeline through JSON, and replays it elsewhere. */
  async function roundTrip(act: Act, options: CreateHumanOptions) {
    const session = { seed: 42, cursor: false, ...options };
    const recorded = await onFreshPage(async (page) => {
      const untouched = await stateOf(page);
      const human = await createHuman(page, session);
      const recording = await human.record({ video: false }, async () => {
        await act(human, page);
      });
      return { untouched, state: await stateOf(page), json: JSON.stringify(recording.timeline) };
    });
    const timeline = parseTimeline(JSON.parse(recorded.json));
    const replayed = await onFreshPage(async (page) => ({
      result: await replayTimeline(page, timeline, { cursor: false }),
      state: await stateOf(page),
    }));
    return { ...recorded, timeline, replayed };
  }

  async function expectSameEnding(act: Act, speed: Speed): Promise<Timeline> {
    const { untouched, state, timeline, replayed } = await roundTrip(act, { speed });
    expect(replayed.result).toMatchObject({ status: 'pass', skipped: 0 });
    // The row proves nothing if the action left no trace to compare.
    expect(state).not.toEqual(untouched);
    expect(replayed.state).toEqual(state);
    return timeline;
  }

  for (const [type, act] of Object.entries(ROWS)) {
    it(`${type} ends in the same state`, async () => {
      const timeline = await expectSameEnding(act, 'fast');
      expect(timeline.events.at(-1)?.type).toBe(type);
    });
  }

  for (const [name, act] of Object.entries(VARIANTS)) {
    // Instant: these are about where an action ends, not how it gets there.
    it(`${name} ends in the same state`, async () => {
      await expectSameEnding(act, 'instant');
    });
  }

  it('an upload from memory asks for a file instead of attaching one of the same name', async () => {
    const [name, mimeType, buffer] = [join(files, 'a.txt'), 'text/plain', Buffer.from('mine')];
    const { timeline, replayed } = await roundTrip(
      (human) => human.upload('#file', { name, mimeType, buffer }),
      { speed: 'instant' },
    );
    expect(timeline.events[0]?.params).toMatchObject({ files: name, unresolved: ['files'] });
    expect(replayed.result).toMatchObject({ status: 'fail', failedIndex: 0 });
    expect(replayed.result.steps[0]?.error).toContain('no path was recorded for its files');
  });

  it('assert holds or fails by itself', async () => {
    const check = (params: Record<string, unknown>) =>
      onFreshPage((page) =>
        replayTimeline(page, parseTimeline([{ type: 'assert', params }]), { cursor: false }),
      );
    expect((await check({ kind: 'visible', target: '#btn' })).status).toBe('pass');
    expect((await check({ kind: 'text', target: '#btn', value: 'Go' })).status).toBe('pass');
    expect((await check({ kind: 'url', value: `${ORIGIN}/` })).status).toBe('pass');
    expect((await check({ kind: 'text', target: '#btn', value: 'Stop' })).status).toBe('fail');
    expect((await check({ kind: 'url', value: `${ORIGIN}/x` })).status).toBe('fail');
  });

  it('moves the cursor along the same path, whatever the seed and personality were', async () => {
    const paths: string[][] = [];
    const flow: Act = async (human) => {
      await human.click('#btn');
      await human.type('#name', 'same');
    };
    // The path is what the seed and the personality decide, so watch the
    // coordinates themselves: a page may merge moves that arrive together.
    const watch = (page: Page): void => {
      const path: string[] = [];
      paths.push(path);
      const move = page.mouse.move.bind(page.mouse);
      page.mouse.move = (x, y, options) => {
        path.push(`${x},${y}`);
        return move(x, y, options);
      };
    };
    const { personality, seed } = await onFreshPage(async (page) => {
      watch(page);
      const human = await createHuman(page, {
        personality: blend('distracted', 'fast', 0.4),
        seed: 42,
        speed: 'fast',
        cursor: false,
      });
      const recording = await human.record(
        { video: false },
        () => flow(human, page) as Promise<void>,
      );
      const timeline = parseTimeline(JSON.parse(JSON.stringify(recording.timeline)));
      await onFreshPage(async (other) => {
        watch(other);
        await replayTimeline(other, timeline, { cursor: false });
      });
      return timeline;
    });
    expect(seed).toBe(42);
    expect(personality).toBe('distracted+fast@0.40');
    expect(paths[0]?.length).toBeGreaterThan(5);
    expect(paths[1]).toEqual(paths[0]);
  });
});
