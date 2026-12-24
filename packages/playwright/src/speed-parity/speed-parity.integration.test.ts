import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHuman, type Human, type Speed } from '../index';

/**
 * The promise behind `speed: 'instant'`: a flow that runs instantly in CI and
 * humanly on a desk leaves the page in the same state. One row per primitive,
 * run at both speeds on a fresh page; what is compared is what the page holds
 * afterwards, not what was dispatched on the way.
 */

/** Long enough to reach past the middle of its field, where a click lands. */
const FULL = 'a-value-that-fills-its-field@example.com';
const LETTER = 'Dear reader, this is a letter\nof several lines, some of them\nlonger than others.';

const PAGE = `<!doctype html><body style="margin:0;height:3000px;position:relative">
  <style>
    body > * { position: absolute; left: 40px }
    #menu:not(:hover) #tooltip { display: none }
    #slot { left: 400px; top: 400px; width: 120px; height: 120px }
  </style>
  <button id="button" style="top:20px">Button</button>
  <input id="field" style="top:60px;width:300px">
  <div id="wrapper" style="top:90px"><input id="next" style="width:300px"></div>
  <textarea id="notes" style="top:120px;width:300px;height:80px"></textarea>
  <input id="filled" value="already here" style="top:220px">
  <div id="picker" style="top:20px;left:200px" onclick="document.getElementById('field').focus()">Pick</div>
  <input id="full" value="${FULL}" style="top:220px;left:300px;width:150px">
  <input id="email" type="email" value="${FULL}" style="top:220px;left:480px;width:150px">
  <textarea id="letter" style="top:20px;left:480px;width:200px;height:60px">${LETTER}</textarea>
  <div id="editor" contenteditable style="top:100px;left:480px;width:200px"><p>${FULL}</p><p>And <b>bold</b></p></div>
  <label for="filled" id="filled-label" style="top:200px">Filled</label>
  <label for="email" id="email-label" style="top:200px;left:480px">Email</label>
  <label id="due-label" style="top:190px;left:700px">Due <input id="due" type="date" value="2026-02-02"></label>
  <input id="at" type="time" value="13:45" style="top:220px;left:700px">
  <label style="top:250px"><input id="agree" type="checkbox">Agree</label>
  <label style="top:275px"><input id="agreed" type="checkbox" checked>Agreed</label>
  <select id="plan" style="top:300px"><option value="free">Free<option value="pro">Pro</select>
  <input id="file" type="file" style="top:330px">
  <p id="text" style="top:350px;margin:0">Some words <b>worth</b> selecting</p>
  <div id="menu" style="top:380px">Menu<span id="tooltip"> with a tooltip</span></div>
  <div id="card" draggable="true" style="top:420px;width:80px;height:40px">Card</div>
  <div id="slot"></div>
  <div id="list" style="top:560px;width:300px;height:120px;overflow:auto">
    ${Array.from({ length: 30 }, (_, i) => `<div data-row="${i}" style="height:30px">row ${i}</div>`).join('')}
  </div>
  <h2 id="far" style="top:1800px;margin:0">Far down</h2>
  <button id="far-button" style="top:2300px">Far button</button>
  <script>
    window.seen = [];
    for (const type of ['click', 'dblclick', 'contextmenu', 'drop'])
      document.addEventListener(type, (e) => {
        if (type === 'contextmenu') e.preventDefault();
        window.seen.push(type + ' ' + e.target.id);
      });
    document.addEventListener('dragover', (e) => { if (e.target.id === 'slot') e.preventDefault(); });
    document.addEventListener('drop', (e) => {
      e.preventDefault();
      e.target.append(document.getElementById('card'));
    });
    window.shortcuts = [];
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); window.shortcuts.push(e.key); }
    });
  </script>
</body>`;

/** Everything a primitive could have left behind. */
const readState = (page: Page) =>
  page.evaluate(() => {
    const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
    const checked = (id: string) => (document.getElementById(id) as HTMLInputElement).checked;
    const spied = window as unknown as { seen: string[]; shortcuts: string[] };
    return {
      seen: spied.seen,
      shortcuts: spied.shortcuts,
      fields: ['field', 'next', 'notes', 'filled', 'plan'].map(value),
      full: ['full', 'email', 'letter'].map(value),
      picked: ['due', 'at'].map(value),
      // A date with only some of its parts has no value either.
      isIncomplete: ['due', 'at'].some(
        (id) => (document.getElementById(id) as HTMLInputElement).validity.badInput,
      ),
      editor: document.getElementById('editor')?.innerHTML,
      checked: ['agree', 'agreed'].map(checked),
      files: Array.from(
        (document.getElementById('file') as HTMLInputElement).files ?? [],
        (file) => file.name,
      ),
      focused: document.activeElement?.id,
      selection: document.getSelection()?.toString(),
      tooltip: (document.getElementById('tooltip') as HTMLElement).offsetWidth > 0,
      cardIn: document.getElementById('card')?.parentElement?.id,
      scrolled: [window.scrollX, window.scrollY, document.getElementById('list')?.scrollTop],
    };
  });
type State = Awaited<ReturnType<typeof readState>>;

type Primitive = readonly [
  name: string,
  act: (human: Human, page: Page) => Promise<unknown>,
  after: Partial<State>,
];
/** With what each is expected to have done, so that two speeds failing alike do not pass. */
const PRIMITIVES: readonly Primitive[] = [
  ['click', (human) => human.click('#button'), { seen: ['click button'] }],
  ['rightClick', (human) => human.rightClick('#button'), { seen: ['contextmenu button'] }],
  [
    'doubleClick',
    (human) => human.doubleClick('#button'),
    { seen: ['click button', 'click button', 'dblclick button'] },
  ],
  ['hover', (human) => human.hover('#menu'), { tooltip: true }],
  ['move', (human) => human.move('#menu'), { tooltip: true }],
  ['drag', (human) => human.drag('#card', '#slot'), { cardIn: 'slot', seen: ['drop slot'] }],
  [
    'type',
    (human) => human.type('#field', 'Añadir 🎉\tand on'),
    { fields: ['Añadir 🎉', 'and on', '', 'already here', 'free'] },
  ],
  [
    'type, several lines',
    (human) => human.type('#notes', 'one\r\ntwo'),
    { fields: ['', '', 'one\ntwo', 'already here', 'free'] },
  ],
  [
    'paste',
    (human) => human.paste('#notes', 'one\ntwo'),
    { fields: ['', '', 'one\ntwo', 'already here', 'free'] },
  ],
  ...(['type', 'paste'] as const).map(
    (act): Primitive => [
      `${act}, into fields that hold something`,
      async (human) => {
        await human[act]('#filled', '!');
        for (const field of ['#full', '#email', '#letter', '#editor']) await human[act](field, '0');
      },
      {
        fields: ['', '', '', 'already here!', 'free'],
        full: [`${FULL}0`, `${FULL}0`, `${LETTER}0`],
        editor: `<p>${FULL}</p><p>And <b>bold0</b></p>`,
      },
    ],
  ),
  [
    'type, over what was selected before',
    async (human) => {
      await human.selectText('#full');
      await human.type('#full', '0');
    },
    { full: [`${FULL}0`, FULL, LETTER] },
  ],
  ...(['type', 'paste'] as const).map(
    (act): Primitive => [
      `${act}, into what a label is for`,
      async (human) => {
        await human[act]('#filled-label', '!');
        await human[act]('#email-label', '0');
        await human[act]('#due-label', '2027-11-30');
      },
      {
        fields: ['', '', '', 'already here!', 'free'],
        full: [FULL, `${FULL}0`, LETTER],
        picked: ['2027-11-30', '13:45'],
      },
    ],
  ),
  ...(['type', 'paste'] as const).map(
    (act): Primitive => [
      `${act}, into part of an editor`,
      (human) => human[act]('#editor p:first-child', '0'),
      { editor: `<p>${FULL}0</p><p>And <b>bold</b></p>`, focused: 'editor' },
    ],
  ),
  [
    'type, through what hands the focus on',
    async (human) => {
      await human.type('#picker', 'one');
      await human.type('#wrapper', 'two');
    },
    { fields: ['one', 'two', '', 'already here', 'free'] },
  ],
  ['clear', (human) => human.clear('#filled'), { fields: ['', '', '', '', 'free'] }],
  [
    'clear, what a label is for',
    (human) => human.clear('#filled-label'),
    { fields: ['', '', '', '', 'free'] },
  ],
  [
    'clear, part of an editor, and again',
    async (human) => {
      await human.clear('#editor p:first-child');
      await human.clear('#editor p:first-child');
    },
    { editor: '<p><br></p><p>And <b>bold</b></p>' },
  ],
  [
    'clear, a date and a time',
    async (human) => {
      await human.clear('#due');
      await human.clear('#at');
    },
    { picked: ['', ''], isIncomplete: false },
  ],
  ['check', (human) => human.check('#agree'), { checked: [true, true] }],
  ['uncheck', (human) => human.uncheck('#agreed'), { checked: [false, false] }],
  [
    'selectOption',
    (human) => human.selectOption('#plan', 'pro'),
    { fields: ['', '', '', 'already here', 'pro'] },
  ],
  ['selectText', (human) => human.selectText('#text'), { selection: 'Some words worth selecting' }],
  [
    'selectText, part of it',
    (human) => human.selectText('#text', { text: 'words worth' }),
    { selection: 'words worth' },
  ],
  [
    'upload',
    (human) =>
      human.upload('#file', { name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('a') }),
    { files: ['a.txt'] },
  ],
  ['press', (human) => human.press('Mod+S'), { shortcuts: ['s'] }],
  [
    'press, a character',
    async (human, page) => {
      await page.focus('#field');
      await human.press('q');
    },
    { fields: ['q', '', '', 'already here', 'free'] },
  ],
  ['read', (human) => human.read('#text'), { scrolled: [0, 0, 0] }],
  ['scroll', (human) => human.scroll(), { scrolled: [0, 700, 0] }],
  [
    'scroll a page that is locked',
    async (human, page) => {
      await page.evaluate(() => {
        document.body.style.overflow = 'hidden';
      });
      await human.scroll({ by: 500 });
      await human.scroll('#far');
    },
    { scrolled: [0, 0, 0] },
  ],
  ['scroll to an element', (human) => human.scroll('#far'), { scrolled: [0, 1800, 0] }],
  ['scroll to the end', (human) => human.scroll('end'), { scrolled: [0, 2300, 0] }],
  [
    'scroll a container',
    (human) => human.scroll('[data-row="12"]', { within: '#list' }),
    { scrolled: [0, 0, 360] },
  ],
  [
    'scroll the page with the cursor on a list',
    async (human) => {
      await human.hover('#list');
      await human.scroll({ by: 500 });
    },
    { scrolled: [0, 500, 0] },
  ],
];

describe('a primitive leaves the page the same at every speed (integration)', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => {
    await browser?.close();
  });

  const run = async (
    speed: Speed,
    act: (human: Human, page: Page) => Promise<unknown>,
  ): Promise<State> => {
    const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.setContent(PAGE);
      const human = await createHuman(page, { personality: 'fast', seed: 'parity', speed });
      await act(human, page);
      return await readState(page);
    } finally {
      await context.close();
    }
  };

  /** Fields a person gets nowhere with, and what Playwright says about each. */
  const OUT_OF_REACH = [
    ['a covered field', '#field', /intercepts pointer events/],
    ['a disabled field', '#next', /not enabled/],
    ['a read-only field', '#filled', /not editable/],
  ] as const;

  for (const speed of ['fast', 'instant'] as const satisfies readonly Speed[]) {
    for (const [name, field, reason] of OUT_OF_REACH) {
      it(`type, paste and clear fail on ${name} (${speed})`, async () => {
        const state = await run(speed, async (human, page) => {
          await page.evaluate(() => {
            const input = (id: string) => document.getElementById(id) as HTMLInputElement;
            const cover = document.createElement('div');
            cover.style.cssText = 'top:55px;width:400px;height:32px;z-index:1';
            input('field').before(cover);
            input('field').value = 'here too';
            input('next').value = 'and here';
            input('next').disabled = true;
            input('filled').readOnly = true;
          });
          page.setDefaultTimeout(700);
          await expect(human.type(field, 'x')).rejects.toThrow(reason);
          await expect(human.paste(field, 'x')).rejects.toThrow(reason);
          await expect(human.clear(field)).rejects.toThrow(reason);
        });
        expect(state.fields).toEqual(['here too', 'and here', '', 'already here', 'free']);
      });
    }
  }

  for (const [name, act, expected] of PRIMITIVES) {
    it(name, async () => {
      const [fast, instant] = [await run('fast', act), await run('instant', act)];
      expect(fast).toMatchObject(expected);
      expect(instant).toEqual(fast);
    });
  }
});
