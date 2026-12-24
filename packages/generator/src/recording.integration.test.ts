import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { type Recorded, record } from './testing/recording';
import { type Site, serveSite } from './testing/site';

/**
 * Someone uses a page, and the recorder says what they did.
 *
 * Every scenario drives a real page with a mouse and a keyboard, and lists the
 * steps that should come out. Then the steps are replayed, and exported and
 * run, each on a fresh page that has to end up like the first one.
 */

/** A page that notes down what happens to it. */
const html = (body: string, script = ''): string => `<!doctype html>
<meta charset="utf-8">
<style>* { margin: 0; font: 16px sans-serif } input, button, select { margin: 4px }</style>
${body}
<ol id="log"></ol>
<script>
  const log = (text) => {
    const li = document.createElement('li');
    li.textContent = text + ';';
    document.querySelector('#log').append(li);
  };
  ${script}
</script>`;

/** Clicks, noted by the id of the element that got them. */
const LOG_CLICKS = `addEventListener('click', (e) => { if (e.target.id) log('click ' + e.target.id); });`;

const pages: Record<string, string> = {
  '/form': html(
    `<form>
      <label for="name">Name</label> <input id="name">
      <label for="city">City</label> <input id="city" value="Rosario">
      <button>Send</button>
    </form>`,
    `document.forms[0].onsubmit = (e) => { e.preventDefault(); log('sent ' + e.target[0].value); };`,
  ),
  '/text': html(
    `<label>Notes <textarea id="notes" rows="4"></textarea></label>
     <label>Chat <textarea id="chat"></textarea></label>
     <div id="rich" contenteditable role="textbox" aria-label="Post" style="border:1px solid"></div>
     <label>Password <input type="password" id="password"></label>
     <label>Code <input id="code" oninput="this.value = this.value.toUpperCase()"></label>`,
    `document.querySelector('#chat').onkeydown = (e) => {
       if (e.key !== 'Enter') return;
       e.preventDefault(); log('said ' + e.target.value); e.target.value = '';
     };
     // An editor that puts what is pasted in place itself, as many do.
     document.querySelector('#rich').onpaste = (e) => {
       e.preventDefault(); e.target.append(e.clipboardData.getData('text/plain'));
     };`,
  ),
  '/buttons': html(
    `<button id="plus">+</button> <a href="#there" id="there">there</a>
     <div role="dialog" aria-label="Offer" style="width:600px;height:300px">
       <p>Take it or leave it</p> <div id="take" style="width:80px">Take it</div>
     </div>
     <div id="star" tabindex="0" role="button">Star</div>
     <ul><li>one <button id="d1">Delete</button></li><li>two <button id="d2">Delete</button></li></ul>`,
    `${LOG_CLICKS} document.querySelector('#star').onkeydown = (e) => log('key [' + e.key + ']');`,
  ),
  '/toggles': html(
    `<style>.styled input { position: absolute; opacity: 0; width: 0; height: 0 } .styled b { padding: 4px }</style>
     <label><input type="checkbox" id="terms"> I agree</label>
     <input type="checkbox" id="news"><label for="news">Send me news</label>
     <label class="styled"><input type="radio" name="plan" value="basic"><b>Basic</b></label>
     <label class="styled"><input type="radio" name="plan" value="pro"><b>Pro</b></label>
     <input type="checkbox" id="locked" aria-label="Locked">
     <label for="email">Email</label> <input id="email">
     <label>Size <select id="size"><option>small<option>medium<option>large</select></label>`,
    `${LOG_CLICKS} document.querySelector('#locked').onclick = (e) => e.preventDefault();`,
  ),
  '/reading': html(
    `<p id="first">The quick brown fox</p><p id="second">jumps over the lazy dog</p>`,
    `document.onselectionchange = () => {
       document.querySelector('#log').textContent = 'selected [' + getSelection() + ']';
     };`,
  ),
  '/leaving': html(
    `<div id="card" style="width:200px;height:80px">Open the shop</div>
     <label>Code <input id="code"></label>`,
    `document.querySelector('#card').onclick = () => { location.href = '/arrived'; };
     document.querySelector('#code').oninput = (e) => {
       // Another site, which the browser opens in another process.
       const url = location.href.replace('127.0.0.1', 'localhost').replace('leaving', 'arrived');
       if (e.target.value.length === 4) location.href = url;
     };`,
  ),
  '/arrived': html('<button id="hello">Hello</button>', LOG_CLICKS),
  '/component': html(
    `<x-signup><template shadowrootmode="open">
       <label>Nickname <input></label>
       <label><input type="checkbox"> Remember me</label>
       <button>Join</button>
     </template></x-signup>`,
    `document.querySelector('x-signup').shadowRoot.querySelector('button').onclick = () => log('joined');`,
  ),
  '/pickers': html(
    `<input type="date" id="day" aria-label="Day"> <input type="color" id="color" aria-label="Color">
     <input type="range" id="volume" aria-label="Volume" style="width:200px">
     <output id="out"></output>`,
    `document.querySelector('#volume').oninput = (e) => {
       document.querySelector('#out').value = e.target.value;
     };`,
  ),
  '/upload': html(
    `<input type="file" id="hidden" hidden multiple> <button id="attach">Attach files</button>
     <label>Photo <input type="file" id="photo"></label>`,
    `document.querySelector('#attach').onclick = () => document.querySelector('#hidden').click();`,
  ),
  '/panels': html(
    `<div id="list" style="width:300px;height:120px;overflow:auto"><div style="height:2000px">Long</div></div>
     <div id="wide" style="width:300px;height:60px;overflow:auto"><div style="width:2000px">Wide</div></div>
     <div id="feed" style="width:300px;height:60px;overflow:auto"><div style="height:2000px">Feed</div></div>
     <input id="search" aria-label="Search"> <button id="follow">Follow</button>
     <div style="height:3000px"></div>`,
    `document.querySelector('#follow').onclick = () => { document.querySelector('#feed').scrollTop = 400; };`,
  ),
  '/drags': html(
    `<div id="track" style="position:relative;width:300px;height:20px;margin:20px;background:#ccc">
       <div id="thumb" style="position:absolute;left:0;width:20px;height:20px;background:#333"></div>
     </div>
     <canvas id="canvas" width="300" height="150" style="background:#eee;display:block"></canvas>
     <div style="display:flex;gap:20px">
       <div id="todo" style="width:200px;height:120px;background:#eef"><div id="card" draggable="true">Card</div></div>
       <div id="done" style="width:200px;height:120px;background:#efe"></div>
     </div>`,
    `const thumb = document.querySelector('#thumb');
     thumb.onpointerdown = (e) => thumb.setPointerCapture(e.pointerId);
     thumb.onpointermove = (e) => {
       if (!thumb.hasPointerCapture(e.pointerId)) return;
       const x = Math.max(0, Math.min(280, e.clientX - 20 - 10));
       thumb.style.left = x + 'px';
     };
     thumb.onpointerup = () => log('thumb at ' + Math.round(parseFloat(thumb.style.left)));
     const canvas = document.querySelector('#canvas');
     canvas.onmousedown = (e) => log('from ' + e.offsetX + ',' + e.offsetY);
     canvas.onmouseup = (e) => log('to ' + e.offsetX + ',' + e.offsetY);
     const card = document.querySelector('#card');
     card.ondragstart = (e) => e.dataTransfer.setData('text/plain', 'card');
     for (const column of document.querySelectorAll('#todo, #done')) {
       column.ondragover = (e) => e.preventDefault();
       column.ondrop = (e) => { e.preventDefault(); column.append(card); log('dropped in ' + column.id); };
     }`,
  ),
  '/frames': html(
    `<button id="main">Main</button> <a href="/arrived" target="_blank">New tab</a>
     <iframe src="/arrived" title="Payment" style="width:300px;height:100px"></iframe>`,
    LOG_CLICKS,
  ),
};

/** Where these pages put the slider, for the points a drag on it is recorded with. */
const VOLUME_POINT = expect.stringMatching(
  /^drag role=slider\[name="Volume"\] -> point\(\d+(\.\d+)?, \d+(\.\d+)?\)$/,
);

interface Scenario {
  readonly name: string;
  readonly path: string;
  readonly act: (page: Page, steps: () => readonly string[]) => Promise<void>;
  readonly steps: readonly unknown[];
  /** Why the result is not compared with a replay, for steps nothing can replay yet. */
  readonly notReplayed?: string;
  /** Why running the export does not get to the end. */
  readonly notExported?: string;
}

const NAME = 'role=textbox[name="Name"]';
const CITY = 'role=textbox[name="City"]';

/** Press, move and release, the way a hand does. */
async function drag(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 4 });
  await page.mouse.move(...to, { steps: 4 });
  await page.mouse.up();
}

const scenarios: Scenario[] = [
  // ────────── typing ──────────
  {
    name: 'a pause while typing does not start another step',
    path: '/form',
    act: async (page, steps) => {
      await page.locator('#name').click();
      await page.keyboard.type('hello');
      await expect.poll(() => steps().at(-1)).toBe(`type ${NAME} = "hello"`);
      await page.keyboard.type(' world');
    },
    steps: [`click ${NAME}`, `type ${NAME} = "hello world"`],
  },
  {
    name: 'a field that already had text is cleared first',
    path: '/form',
    act: async (page) => {
      await page.locator('#city').click();
      await page.keyboard.press('End');
      await page.keyboard.type(', Argentina');
    },
    steps: [`click ${CITY}`, `clear ${CITY}`, `type ${CITY} = "Rosario, Argentina"`],
  },
  {
    name: 'emptying a field clears it, and typing nothing is nothing',
    path: '/form',
    act: async (page, steps) => {
      await page.locator('#name').click();
      await page.keyboard.type('x');
      await expect.poll(() => steps().at(-1)).toBe(`type ${NAME} = "x"`);
      await page.keyboard.press('Backspace');
      await page.locator('#city').click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('Backspace');
    },
    steps: [`click ${NAME}`, `click ${CITY}`, `clear ${CITY}`],
  },
  {
    name: 'coming back to a field is another edit of it',
    path: '/form',
    act: async (page) => {
      await page.locator('#name').click();
      await page.keyboard.type('Ada');
      await page.keyboard.press('Tab');
      await page.keyboard.type('Paris');
      await page.locator('#name').click();
      await page.keyboard.press('End');
      await page.keyboard.type(' L');
    },
    steps: [
      `click ${NAME}`,
      `type ${NAME} = "Ada"`,
      'press Tab',
      `clear ${CITY}`,
      `type ${CITY} = "Paris"`,
      `click ${NAME}`,
      `clear ${NAME}`,
      `type ${NAME} = "Ada L"`,
    ],
  },
  {
    name: 'a paste is a paste',
    path: '/form',
    act: async (page) => {
      await page.locator('#city').click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('ControlOrMeta+c');
      await page.locator('#name').click();
      await page.keyboard.press('ControlOrMeta+v');
    },
    steps: [`click ${CITY}`, `click ${NAME}`, `paste ${NAME} = "Rosario"`],
  },
  {
    name: 'a paste the page puts in place itself',
    path: '/text',
    act: async (page) => {
      await page.locator('#notes').click();
      await page.keyboard.type('note');
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('ControlOrMeta+x');
      await page.locator('#rich').click();
      await page.keyboard.press('ControlOrMeta+v');
    },
    steps: [
      'click role=textbox[name="Notes"]',
      'click role=textbox[name="Post"]',
      'paste role=textbox[name="Post"] = "note"',
    ],
  },
  {
    name: 'a shortcut that edits the text is part of typing, and any other is a key',
    path: '/form',
    act: async (page) => {
      await page.locator('#name').click();
      await page.keyboard.type('Ada');
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type('Grace');
      await page.keyboard.press('ControlOrMeta+k');
    },
    steps: [`click ${NAME}`, `type ${NAME} = "Grace"`, 'press Mod+K'],
  },
  {
    name: 'Enter in a form sends it, and does not also click its button',
    path: '/form',
    act: async (page) => {
      await page.locator('#name').click();
      await page.keyboard.type('Ada');
      await page.keyboard.press('Enter');
    },
    steps: [`click ${NAME}`, `type ${NAME} = "Ada"`, 'press Enter'],
  },
  {
    name: 'Enter in a longer text is a line of it, unless the page takes it',
    path: '/text',
    act: async (page) => {
      await page.locator('#notes').click();
      await page.keyboard.type('one');
      await page.keyboard.press('Enter');
      await page.keyboard.type('two');
      await page.locator('#rich').click();
      await page.keyboard.type('a  b');
      await page.keyboard.press('Enter');
      await page.keyboard.type('c');
      await page.locator('#chat').click();
      await page.keyboard.type('hi');
      await page.keyboard.press('Enter');
      await page.keyboard.type('bye');
    },
    steps: [
      'click role=textbox[name="Notes"]',
      'type role=textbox[name="Notes"] = "one\\ntwo"',
      'click role=textbox[name="Post"]',
      'type role=textbox[name="Post"] = "a  b\\nc"',
      'click role=textbox[name="Chat"]',
      'type role=textbox[name="Chat"] = "hi"',
      'press Enter',
      'type role=textbox[name="Chat"] = "bye"',
    ],
  },
  {
    name: 'a password is masked while it is typed, and gone when it is erased',
    path: '/text',
    act: async (page) => {
      await page.locator('#password').click();
      await page.keyboard.type('hunter2');
    },
    steps: ['click role=textbox[name="Password"]', 'type role=textbox[name="Password"]'],
    notReplayed: 'the value is not recorded',
  },

  // ────────── clicks ──────────
  {
    name: 'a click goes to the element clicked, not to the region around it',
    path: '/buttons',
    act: async (page) => {
      await page.locator('#take').click();
      await page.locator('#d2').click();
    },
    steps: ['click text="Take it"', 'click #d2'],
  },
  {
    name: 'quick clicks on a button all count',
    path: '/buttons',
    act: async (page) => {
      await page.locator('#plus').click({ clickCount: 3 });
    },
    steps: Array(3).fill('click role=button[name="+"]'),
  },
  {
    name: 'Enter and Space press a button once',
    path: '/buttons',
    act: async (page) => {
      await page.locator('#plus').focus();
      await page.keyboard.press('Space');
      await page.locator('#plus').click();
      await page.keyboard.press('Enter');
      await page.locator('#star').click();
      await page.keyboard.press('Space');
    },
    steps: [
      'click role=button[name="+"]',
      'click role=button[name="+"]',
      'press Enter',
      'click role=button[name="Star"]',
      'press Space',
    ],
  },
  {
    name: 'a checkbox is checked, however it was',
    path: '/toggles',
    act: async (page) => {
      await page.locator('#terms').click();
      await page.getByText('Send me news').click();
      await page.keyboard.press('Space');
      await page.getByText('Pro').click();
      await page.locator('#locked').click();
    },
    steps: [
      'check role=checkbox[name="I agree"]',
      'check role=checkbox[name="Send me news"]',
      'uncheck role=checkbox[name="Send me news"]',
      'check text="Pro"',
      'click role=checkbox[name="Locked"]',
    ],
  },
  {
    name: 'a label is clicked once, and a list is chosen from',
    path: '/toggles',
    act: async (page) => {
      await page.getByText('Email').click();
      await page.keyboard.type('a@b.c');
      await page.locator('#size').focus();
      await page.keyboard.type('la');
    },
    steps: [
      'click text="Email"',
      'type role=textbox[name="Email"] = "a@b.c"',
      'selectOption role=combobox[name="Size"] = ["large"]',
    ],
  },
  {
    name: 'a triple click selects, and is not a click as well',
    path: '/reading',
    act: async (page) => {
      await page.locator('#second').click({ clickCount: 3 });
      // The browser announces a selection a moment after making it.
      await expect.poll(() => page.locator('#log').textContent()).toContain('jumps');
    },
    steps: ['selectText text="jumps over the lazy dog"'],
  },
  {
    name: 'a click that leaves the page at once is kept',
    path: '/leaving',
    act: async (page) => {
      await page.locator('#card').click();
      await page.waitForURL('**/arrived');
      await page.locator('#hello').click();
    },
    steps: ['click text="Open the shop"', 'click role=button[name="Hello"]'],
  },
  {
    name: 'text that leaves for another site at once is kept',
    path: '/leaving',
    act: async (page) => {
      await page.locator('#code').click();
      await page.keyboard.type('1234');
      await page.waitForURL('**/arrived');
      await page.locator('#hello').click();
    },
    steps: [
      'click role=textbox[name="Code"]',
      'type role=textbox[name="Code"] = "1234"',
      'click role=button[name="Hello"]',
    ],
  },

  // ────────── what the page is made of ──────────
  {
    name: 'fields and buttons inside a web component',
    path: '/component',
    act: async (page) => {
      await page.getByLabel('Nickname').click();
      await page.keyboard.type('toti');
      await page.getByRole('checkbox').click();
      await page.getByRole('button').click();
    },
    steps: [
      'click role=textbox[name="Nickname"]',
      'type role=textbox[name="Nickname"] = "toti"',
      'check role=checkbox[name="Remember me"]',
      'click role=button[name="Join"]',
    ],
  },
  {
    name: 'a range input ends at the same value, by pointer and by key',
    path: '/pickers',
    act: async (page) => {
      const box = await page.locator('#volume').boundingBox();
      if (!box) throw new Error('no range');
      const y = box.y + box.height / 2;
      await drag(page, [box.x + 100, y], [box.x + 160, y]);
      await page.mouse.click(box.x + 30, y);
      await page.keyboard.press('ArrowRight');
    },
    steps: [VOLUME_POINT, VOLUME_POINT, 'press ArrowRight'],
  },
  {
    name: 'a date keeps the value it was set to',
    path: '/pickers',
    act: async (page) => {
      await page.locator('#day').focus();
      await page.keyboard.type('03092026');
    },
    steps: ['type role=textbox[name="Day"] (date) = "2026-03-09"'],
    notReplayed: 'no primitive sets a date field',
  },
  {
    name: 'files are an upload, not a click on what opens the dialog',
    path: '/upload',
    act: async (page) => {
      const files = ['a.png', 'b.png'].map((name) => ({
        name,
        mimeType: 'image/png',
        buffer: Buffer.from(name),
      }));
      const chooser = page.waitForEvent('filechooser');
      await page.locator('#attach').click();
      await (await chooser).setFiles(files);
      const second = page.waitForEvent('filechooser');
      await page.locator('#photo').click();
      await (await second).setFiles(files.slice(0, 1));
    },
    steps: ['upload #hidden = ["a.png","b.png"]', 'upload role=button[name="Photo"] = ["a.png"]'],
    notReplayed: 'the user has to say where the files are',
  },

  // ────────── scrolling and dragging ──────────
  {
    name: 'scrolling the page',
    path: '/panels',
    act: async (page) => {
      await page.mouse.move(600, 500);
      await page.mouse.wheel(0, 400);
      await expect.poll(() => page.evaluate(() => scrollY)).toBe(400);
    },
    steps: ['scroll to:400'],
  },
  {
    name: 'scrolling a panel, in either direction, after what was typed before',
    path: '/panels',
    act: async (page) => {
      await page.locator('#search').click();
      await page.keyboard.type('shoes');
      for (const [id, x, y] of [
        ['list', 0, 300],
        ['wide', 250, 0],
      ] as const) {
        await page.locator(`#${id}`).hover();
        await page.mouse.wheel(x, y);
        await expect
          .poll(() => page.locator(`#${id}`).evaluate((el) => el.scrollLeft + el.scrollTop))
          .toBe(x + y);
      }
      // The page moves this one itself, and will again on replay.
      await page.locator('#follow').click();
    },
    steps: [
      'click role=textbox[name="Search"]',
      'type role=textbox[name="Search"] = "shoes"',
      'scroll to:300 in #list',
      'scroll to:250 in #wide x',
      'click role=button[name="Follow"]',
    ],
    notReplayed: '`within` reaches replay and codegen with another change',
  },
  {
    name: 'a drag on one element goes where the pointer went',
    path: '/drags',
    act: async (page) => {
      await drag(page, [30, 30], [180, 32]);
      const canvas = await page.locator('#canvas').boundingBox();
      if (!canvas) throw new Error('no canvas');
      await drag(page, [canvas.x + 10, canvas.y + 10], [canvas.x + 200, canvas.y + 100]);
    },
    steps: ['drag #thumb -> point(180, 32)', 'drag point(10, 70) -> point(200, 160)'],
  },
  {
    name: 'a card dragged to another column',
    path: '/drags',
    act: async (page) => {
      await page.locator('#card').dragTo(page.locator('#done'));
    },
    steps: ['drag text="Card" -> #done'],
  },

  // ────────── elsewhere ──────────
  {
    name: 'what happens in an iframe or another tab says so',
    path: '/frames',
    act: async (page) => {
      await page.locator('#main').click();
      await page.frameLocator('iframe').getByRole('button').click();
      const popup = page.waitForEvent('popup');
      await page.getByText('New tab').click();
      await (await popup).getByRole('button').click();
    },
    steps: [
      'click role=button[name="Main"]',
      '[iframe] click role=button[name="Hello"]',
      'click role=link[name="New tab"]',
      '[popup] click role=button[name="Hello"]',
    ],
    notExported: 'the steps that will not replay are exported all the same, under a comment',
  },
];

const text = (name: string): string => `role=textbox[name="${name}"]`;

describe('recording', () => {
  let browser: Browser;
  let site: Site;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    site = await serveSite(pages);
  });
  afterAll(async () => {
    await browser.close();
    await site.close();
  });

  for (const { name, path, act, steps, notReplayed, notExported } of scenarios) {
    describe(name, () => {
      let recording: Promise<Recorded> | undefined;
      const recorded = (): Promise<Recorded> => {
        recording ??= record(browser, inject('recorderPath'), `${site.origin}${path}`, act);
        return recording;
      };

      it('is recorded as what the person did', async () => {
        expect((await recorded()).steps).toEqual([`goto ${path}`, ...steps]);
      });

      it.skipIf(notReplayed)('ends the same when replayed', async () => {
        const { replayed, final } = await recorded();
        expect(await replayed()).toEqual(final);
      });

      it.skipIf(notReplayed || notExported)('ends the same when exported and run', async () => {
        const { exported, final } = await recorded();
        expect(await exported()).toEqual(final);
      });
    });
  }

  it('knows what a field that was empty held after the typing, and no more than that', async () => {
    const act = async (page: Page): Promise<void> => {
      const type = async (id: string, keys: string): Promise<void> => {
        await page.locator(id).click();
        await page.keyboard.press('End');
        await page.keyboard.type(keys);
      };
      await type('#notes', 'plain');
      await type('#code', 'ab1'); // the page turns it into capitals
      await type('#chat', 'hi');
      await page.keyboard.press('Enter'); // and empties this one
      await type('#password', 'hunter2');
      await type('#rich', 'no value to speak of');
      await type('#notes', ', and more'); // had text already
    };
    const recorder = inject('recorderPath');
    const { steps, held } = await record(browser, recorder, `${site.origin}/text`, act);

    expect(steps.filter((step) => /^type /.test(step))).toEqual([
      `type ${text('Notes')} = "plain"`,
      expect.stringMatching(/^type role=textbox\[name="Code"\] = "AB1"$/i),
      `type ${text('Chat')} = "hi"`,
      `type ${text('Password')}`,
      `type ${text('Post')} = "no value to speak of"`,
      `type ${text('Notes')} = "plain, and more"`,
    ]);
    expect(held).toEqual(['plain', 'AB1', 'hi', undefined, undefined, undefined]);
  });
});
