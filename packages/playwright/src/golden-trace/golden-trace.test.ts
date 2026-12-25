import type { Locator, Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHuman, type Human, type PersonalityConfig, type PresetName } from '../index';

/**
 * What a seed produces, pinned.
 *
 * `{ seed: 'x' }` promises the same run every time, and people build on it:
 * snapshot tests, recordings that are taken again, bug reports with a seed in
 * them. The planners are each tested for repeating themselves. This is about
 * the whole: every mouse move, key and wheel turn of a flow that uses most
 * primitives, with the time it takes, compared with what the release before
 * this one dispatched.
 *
 * These values are a versioned promise, not a snapshot to refresh. When this
 * test fails, seeded runs change for everyone who upgrades: two draws were
 * swapped, one was added, a constant moved. If that is not the point of the
 * change, the change is wrong. If it is, update the values, and say in the
 * changeset that seeded output is different and for which primitives.
 */
const GOLDEN: Record<PresetName, readonly string[]> = {
  careful: [
    'move: 26 calls in 330ms, ending in move 640.00,360.00 #4d3549af',
    'type: 47 calls in 3258ms, ending in press Enter #941fc7f0',
    'click: 27 calls in 272ms, ending in click #save 591.32,190.18 #ce0b7489',
    'scroll: 50 calls in 1970ms, ending in wheel 0.00,1.00 #57ba66ff',
    'hover: 27 calls in 272ms, ending in hover #card 331.45,262.63 #6606d7c3',
    'drag: 55 calls in 616ms, ending in up #9d443f94',
    'read: 181 calls in 3588ms, ending in move 328.00,478.00 #534d8f24',
    'scroll in a list: 43 calls in 558ms, ending in scrollTo 300 #07cd8613',
  ],
  fast: [
    'move: 26 calls in 90ms, ending in move 640.00,360.00 #57a21e75',
    'type: 47 calls in 1249ms, ending in press Enter #8b4d917b',
    'click: 27 calls in 76ms, ending in click #save 642.01,185.17 #6f1b0966',
    'scroll: 36 calls in 206ms, ending in wheel 0.00,2.00 #dd6262d3',
    'hover: 27 calls in 59ms, ending in hover #card 343.91,269.94 #22f4d94f',
    'drag: 55 calls in 114ms, ending in up #ddf4d4f3',
    'read: 85 calls in 1437ms, ending in move 328.00,478.00 #6c522a06',
    'scroll in a list: 38 calls in 172ms, ending in scrollTo 300 #5189230a',
  ],
  distracted: [
    'move: 26 calls in 550ms, ending in move 640.00,360.00 #37a63089',
    'type: 75 calls in 10160ms, ending in press Enter #a1dbe9f0',
    'click: 27 calls in 695ms, ending in click #save 570.34,183.10 #e3dce230',
    'scroll: 75 calls in 5317ms, ending in wheel 0.00,-3.00 #de9d572d',
    'hover: 27 calls in 533ms, ending in hover #card 325.57,258.61 #6d14a199',
    'drag: 86 calls in 1701ms, ending in up #fcb68ac6',
    'read: 181 calls in 7322ms, ending in move 328.00,551.00 #15b1358c',
    'scroll in a list: 52 calls in 3327ms, ending in scrollTo 300 #b537859a',
  ],
  precise: [
    'move: 26 calls in 278ms, ending in move 640.00,360.00 #51b2d283',
    'type: 47 calls in 2477ms, ending in press Enter #12f45a16',
    'click: 27 calls in 220ms, ending in click #save 597.05,188.14 #d21ed498',
    'scroll: 45 calls in 761ms, ending in wheel 0.00,1.00 #4621d0f1',
    'hover: 27 calls in 205ms, ending in hover #card 273.98,254.08 #92ea6268',
    'drag: 55 calls in 367ms, ending in up #b0a810ec',
    'read: 181 calls in 4001ms, ending in move 328.00,478.00 #a464796d',
    'scroll in a list: 41 calls in 436ms, ending in scrollTo 300 #7f6871ac',
  ],
};

const FLOW: ReadonlyArray<readonly [string, (human: Human) => Promise<unknown>]> = [
  ['move', (human) => human.move({ x: 640, y: 360 })],
  ['type', (human) => human.type('#name', 'Ada Lovelace, café\n')],
  ['click', (human) => human.click('#save')],
  ['scroll', (human) => human.scroll({ by: 900 })],
  ['hover', (human) => human.hover('#card')],
  ['drag', (human) => human.drag('#card', '#slot')],
  ['read', (human) => human.read('#intro')],
  ['scroll in a list', (human) => human.scroll({ by: 300 }, { within: '#list' })],
];

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const VIEWPORT = { width: 1280, height: 720 };
const DOCUMENT_HEIGHT = 4000;

/** Where the page's elements sit, in document coordinates. */
const LAYOUT: Record<string, Box> = {
  '#name': { x: 200, y: 160, width: 320, height: 40 },
  '#save': { x: 560, y: 160, width: 120, height: 40 },
  '#card': { x: 200, y: 1100, width: 180, height: 120 },
  '#slot': { x: 760, y: 1160, width: 180, height: 120 },
  '#intro': { x: 200, y: 1320, width: 600, height: 72 },
  '#list': { x: 900, y: 1200, width: 300, height: 200 },
};
const INTRO = [
  'A paragraph set on three lines, so',
  'that the reading scan has something',
  'to sweep across.',
];

/**
 * A page made of the boxes above, that writes down what is dispatched to it.
 *
 * Not a browser on purpose: fonts, scrollbars and frame timing differ between
 * machines, and the trace must not. The functions the library evaluates in the
 * page do run, against stand-ins for the few globals they read.
 */
function tracedPage(): { page: Page; take: () => string[] } {
  let calls: string[] = [];
  const log = (call: string) => {
    calls.push(call);
  };
  const at = (x: number, y: number) => `${x.toFixed(2)},${y.toFixed(2)}`;
  const scroll = { page: 0, list: 0 };

  const view = {
    scrollX: 0,
    get scrollY() {
      return scroll.page;
    },
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
  };
  // The top window is its own parent.
  vi.stubGlobal('window', Object.assign(view, { parent: view }));
  vi.stubGlobal('document', {
    documentElement: { scrollWidth: VIEWPORT.width, scrollHeight: DOCUMENT_HEIGHT },
    elementFromPoint: () => null,
  });
  vi.stubGlobal('getComputedStyle', () => ({ overflow: 'visible' }));

  const elementAt = (box: () => Box) => ({
    tagName: 'P',
    innerText: INTRO.join('\n'),
    parentElement: null,
    ownerDocument: {
      createTreeWalker: () => {
        const nodes = INTRO.map((textContent, line) => ({ textContent, line }));
        return { nextNode: () => nodes.shift() };
      },
      createRange: () => {
        let selected = { textContent: '', line: 0 };
        return {
          selectNodeContents: (node: typeof selected) => {
            selected = node;
          },
          getClientRects: () => [
            {
              x: box().x,
              y: box().y + selected.line * 24,
              width: selected.textContent.length * 8,
              height: 20,
            },
          ],
        };
      },
    },
    clientHeight: box().height,
    scrollHeight: 1000,
    get scrollTop() {
      return scroll.list;
    },
    scrollTo: ({ top }: { top: number }) => {
      log(`scrollTo ${top}`);
      scroll.list = top;
    },
  });

  const locatorFor = (selector: string): Locator => {
    const box = (): Box => {
      const found = LAYOUT[selector];
      if (!found) throw new Error(`No such element in the traced page: ${selector}`);
      return { ...found, y: found.y - scroll.page };
    };
    const dispatch =
      (type: string) =>
      async ({ position }: { position: { x: number; y: number } }) =>
        log(`${type} ${selector} ${at(box().x + position.x, box().y + position.y)}`);
    return {
      waitFor: async () => undefined,
      boundingBox: async () => box(),
      focus: async () => log(`focus ${selector}`),
      evaluate: async (read: (element: unknown, arg: unknown) => unknown, arg: unknown) =>
        read(elementAt(box), arg),
      click: dispatch('click'),
      hover: dispatch('hover'),
    } as unknown as Locator;
  };

  const page = {
    locator: locatorFor,
    viewportSize: () => VIEWPORT,
    evaluate: async (read: (arg: unknown) => unknown, arg: unknown) => read(arg),
    mouse: {
      move: async (x: number, y: number) => log(`move ${at(x, y)}`),
      down: async () => log('down'),
      up: async () => log('up'),
      wheel: async (dx: number, dy: number) => {
        log(`wheel ${at(dx, dy)}`);
        scroll.page += dy;
      },
    },
    keyboard: {
      press: async (key: string) => log(`press ${key}`),
      insertText: async (text: string) => log(`insert ${text}`),
    },
  } as unknown as Page;

  return {
    page,
    take: () => {
      const taken = calls;
      calls = [];
      return taken;
    },
  };
}

/** FNV-1a: enough to notice that one dispatch among hundreds is different. */
function fingerprint(calls: readonly string[]): string {
  let hash = 0x811c9dc5;
  for (const char of calls.join('\n')) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

describe('golden trace', () => {
  let clock = 0;

  // A clock that only the library's own waits move, by exactly what they ask.
  beforeEach(() => {
    clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    vi.stubGlobal('setTimeout', (wake: () => void, ms: number) => {
      clock += ms;
      queueMicrotask(wake);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** Runs a flow and returns what each step of it dispatched, and how long it took. */
  async function run(personality: PersonalityConfig, flow = FLOW) {
    const { page, take } = tracedPage();
    const human = await createHuman(page, {
      personality,
      seed: 'golden',
      cursor: false,
      pointer: 'mouse',
    });
    const steps: Array<{ name: string; calls: string[]; ms: number }> = [];
    for (const [name, act] of flow) {
      const startedAt = clock;
      await act(human);
      steps.push({ name, calls: take(), ms: clock - startedAt });
    }
    return steps;
  }

  for (const personality of Object.keys(GOLDEN) as PresetName[]) {
    it(`dispatches what it always has with the ${personality} preset`, async () => {
      const trace = (await run(personality)).map(
        ({ name, calls, ms }) =>
          `${name}: ${calls.length} calls in ${Math.round(ms)}ms, ` +
          `ending in ${calls.at(-1)} #${fingerprint(calls)}`,
      );
      expect(trace).toEqual(GOLDEN[personality]);
    });
  }

  // How long a text is, and how much of it is on screen, is up to the page.
  it('goes on the same after a read that had no time for its whole scan', async () => {
    const after = async (wpm: number) => {
      const flow: typeof FLOW = [
        ['read', (human) => human.read('#name')],
        ['move', (human) => human.move({ x: 640, y: 360 })],
        ['type', (human) => human.type('#save', 'the same rhythm')],
      ];
      return run({ extends: 'careful', reading: { wpm, jitter: 0 } }, flow);
    };
    const [slow, hurried] = [await after(200), await after(4000)];
    expect(hurried[0]?.calls.length).toBeLessThan(slow[0]?.calls.length ?? 0);
    // The move starts where the read left the cursor, which is not the same
    // line for both. From where it ends, everything is.
    expect(hurried[2]?.calls).toEqual(slow[2]?.calls);
    expect(hurried[2]?.ms).toBeCloseTo(slow[2]?.ms ?? 0, 6);
  });

  it('is the same run around an overshoot', async () => {
    const withOvershoot = (overshootProbability: number) =>
      run({ extends: 'careful', mouse: { overshootProbability } });
    const without = await withOvershoot(0);
    const always = await withOvershoot(1);
    const commits = (calls: string[]) => calls.filter((call) => !call.startsWith('move'));
    for (const [index, { name, calls }] of always.entries()) {
      const plain = without[index]?.calls ?? [];
      // Same clicks at the same points, same keys, same turns of the wheel.
      expect(commits(calls), name).toEqual(commits(plain));
      expect(calls.at(-1), name).toBe(plain.at(-1));
    }
    const lengths = (steps: typeof always) => steps.map(({ calls }) => calls.length);
    expect(lengths(always)).not.toEqual(lengths(without));
  });
});
