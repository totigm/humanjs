import type { Page } from 'playwright';
import { describe, expect } from 'vitest';
import { drag, html, LOG_CLICKS, playScenarios, type Scenario } from './testing/scenarios';

/**
 * Pages that do with their own code what a browser has controls for.
 *
 * Each one reacts to the events its namesakes in the wild react to, in the same
 * order: lists that open on the press, editors that make their own lines, tags
 * that empty the field they were typed in.
 */

/** A field, or an editor, by its accessible name. */
const box = (name: string): string => `role=textbox[name="${name}"]`;

/** A list of cities over the page. `events` says when a choice is made. */
const CITIES = `
  const cities = ['Lima', 'Paris', 'Rosario'];
  const open = (trigger, onOpen) => {
    const list = document.createElement('div');
    list.setAttribute('role', 'listbox');
    list.style.cssText = 'position:absolute;top:0;left:0;width:200px;background:#eee;pointer-events:auto';
    const close = () => { list.remove(); document.body.style.pointerEvents = ''; trigger.focus(); };
    const pick = (city) => { log('picked ' + city); close(); };
    list.append(...cities.map((city) => {
      const option = document.createElement('div');
      option.setAttribute('role', 'option');
      option.tabIndex = -1;
      option.textContent = city;
      return option;
    }));
    list.onkeydown = (e) => {
      const at = [...list.children].indexOf(document.activeElement);
      const found = cities.findIndex((city) => city.toLowerCase().startsWith(e.key.toLowerCase()));
      if (e.key === 'ArrowDown') list.children[Math.min(at + 1, cities.length - 1)].focus();
      else if (e.key === 'Enter' || e.key === ' ') pick(cities[at]);
      else if (e.key.length === 1 && found >= 0) list.children[found].focus();
      else return;
      e.preventDefault();
    };
    document.body.append(list);
    onOpen(list, pick);
    list.children[0].focus();
  };`;

const pages: Record<string, string> = {
  // Radix, and shadcn on top of it: opens on the press, over its own trigger,
  // chooses on the release of a pointer that moved there, and nothing else on
  // the page takes the pointer.
  '/select-press': html(
    '<button id="city" role="combobox" aria-label="City" style="width:200px">Choose</button>',
    `${CITIES}
     const trigger = document.querySelector('#city');
     const show = () => {
       document.body.style.pointerEvents = 'none';
       open(trigger, (list, pick) => {
         for (const option of list.children) {
           option.onpointermove = () => { option.onpointerup = () => pick(option.textContent); };
         }
       });
     };
     trigger.onpointerdown = (e) => { e.preventDefault(); show(); };
     trigger.onkeydown = (e) => {
       const found = cities.find((city) => city.toLowerCase().startsWith(e.key.toLowerCase()));
       if (e.key.length === 1 && e.key !== ' ' && found) log('picked ' + found);
       if (![' ', 'Enter', 'ArrowDown'].includes(e.key)) return;
       e.preventDefault();
       show();
     };`,
  ),
  // Material: opens on mousedown under a backdrop, and chooses on the click.
  '/select-backdrop': html(
    '<div id="city" role="combobox" aria-label="City" tabindex="0" style="width:200px">Choose</div>',
    `${CITIES}
     const trigger = document.querySelector('#city');
     const show = () => {
       const backdrop = document.createElement('div');
       backdrop.style.cssText = 'position:fixed;inset:0';
       document.body.append(backdrop);
       open(trigger, (list, pick) => {
         for (const option of list.children) {
           option.onclick = () => { backdrop.remove(); pick(option.textContent); };
         }
       });
     };
     trigger.onmousedown = (e) => { e.preventDefault(); show(); };
     trigger.onkeydown = (e) => { if (e.key === ' ') { e.preventDefault(); show(); } };`,
  ),
  // A search field with suggestions, chosen before the field loses the focus.
  '/suggestions': html(
    `<input id="city" role="combobox" aria-label="City"> <input id="next" aria-label="Next">
     <div id="list" role="listbox"></div>`,
    `const field = document.querySelector('#city'), list = document.querySelector('#list');
     let at = -1;
     const pick = (city) => { field.value = city; list.replaceChildren(); log('picked ' + city); };
     field.oninput = () => {
       at = -1;
       list.replaceChildren(...['Lima', 'Paris', 'Rosario'].map((city) => {
         const option = document.createElement('div');
         option.setAttribute('role', 'option');
         option.textContent = city;
         option.onmousedown = (e) => { e.preventDefault(); pick(city); };
         return option;
       }));
     };
     field.onkeydown = (e) => {
       if (e.key === 'ArrowDown') { e.preventDefault(); at += 1; }
       if (e.key === 'Enter' && list.children[at]) { e.preventDefault(); pick(list.children[at].textContent); }
     };`,
  ),
  // ProseMirror and what is built on it, twice: as a document, and as a chat.
  '/editors': html(
    `<style>p { margin: 1em 0 }</style>
     <div id="doc" contenteditable role="textbox" aria-label="Doc" style="white-space:pre-wrap"><p><br></p></div>
     <div id="chat" contenteditable role="textbox" aria-label="Chat" style="white-space:pre-wrap"><p><br></p></div>`,
    `const { doc, chat } = window;
     const line = (e) => { e.preventDefault(); document.execCommand(e.shiftKey ? 'insertLineBreak' : 'insertParagraph'); };
     doc.onkeydown = (e) => { if (e.key === 'Enter') line(e); };
     chat.onkeydown = (e) => {
       if (e.key !== 'Enter') return;
       if (e.shiftKey) { line(e); return; }
       e.preventDefault();
       log('said ' + JSON.stringify(chat.innerText));
       chat.innerHTML = '<p><br></p>';
     };`,
  ),
  // Lexical, Slate: the browser is kept from changing anything.
  '/own-editor': html(
    '<div id="post" contenteditable role="textbox" aria-label="Post" style="white-space:pre-wrap"></div>',
    `const post = document.querySelector('#post');
     let lines = [''];
     post.onbeforeinput = (e) => {
       e.preventDefault();
       if (e.inputType === 'insertText') lines[lines.length - 1] += e.data;
       if (e.inputType === 'insertParagraph') lines.push('');
       queueMicrotask(() => {
         post.replaceChildren(...lines.map((text) => {
           const p = document.createElement('p');
           p.append(text || document.createElement('br'));
           return p;
         }));
         getSelection().selectAllChildren(post.lastChild);
         getSelection().collapseToEnd();
       });
     };`,
  ),
  '/chat': html(
    `<label>Chat <textarea id="chat"></textarea></label>
     <label>Code <textarea id="code">a\tb</textarea></label> <label>Next <input id="next"></label>`,
    `document.querySelector('#chat').onkeydown = (e) => {
       if (e.key !== 'Enter' || e.shiftKey) return;
       e.preventDefault(); log('said ' + JSON.stringify(e.target.value)); e.target.value = '';
     };`,
  ),
  '/tags': html(
    `<label>Tags <input id="tags"></label> <label>Words <input id="words"></label>`,
    `const add = (field) => { log('tag ' + field.value.replace(',', '')); field.value = ''; };
     document.querySelector('#tags').oninput = (e) => { if (e.target.value.endsWith(',')) add(e.target); };
     document.querySelector('#words').onkeydown = (e) => {
       if (e.key === ',') { e.preventDefault(); add(e.target); }
     };`,
  ),
  '/name': html(
    '<form><label>Name <input id="name"></label> <label>City <input id="city"></label></form>',
    `document.forms[0].onsubmit = (e) => { e.preventDefault(); log('sent ' + e.target[0].value); };`,
  ),
  '/buttons': html(
    `<style>#buy:active { transform: scale(0.96) }</style>
     <button id="buy" style="width:160px;height:40px">Buy</button>
     <div id="file" style="width:200px;height:40px;user-select:none">report.pdf</div>
     <a id="docs" href="#docs">Docs</a> <label><input type="checkbox" id="all"> All</label>
     <div id="handle" role="button" style="position:relative;width:60px;height:30px">Move</div>`,
    `${LOG_CLICKS}
     document.querySelector('#file').ondblclick = () => log('opened');
     // What a page makes up is its own doing, and replaying the click does it again.
     document.querySelector('#buy').onclick = (e) => {
       e.target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
       e.target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
     };
     const handle = document.querySelector('#handle');
     handle.onpointerdown = (e) => handle.setPointerCapture(e.pointerId);
     handle.onpointermove = (e) => {
       if (handle.hasPointerCapture(e.pointerId)) handle.style.left = e.clientX - 30 + 'px';
     };
     handle.onpointerup = () => log('moved to ' + handle.style.left);`,
  ),
  '/scrolling': html(
    `<button id="top" style="position:fixed;right:0">Down</button>
     <x-list><template shadowrootmode="open">
       <div id="list" style="width:300px;height:120px;overflow:auto"><div style="height:2000px">Long</div></div>
     </template></x-list>
     <div style="height:4000px"></div>`,
    `// The wheel sets where to go, and the page gets there on its own.
     let to = 0;
     addEventListener('wheel', (e) => {
       if (e.target.localName === 'x-list') return;
       e.preventDefault();
       to = Math.min(3000, to + e.deltaY);
       const step = () => {
         scrollTo(0, scrollY + Math.ceil((to - scrollY) * 0.1));
         if (scrollY < to) requestAnimationFrame(step);
       };
       step();
     }, { passive: false });
     document.querySelector('#top').onclick = () => { to = 2000; scrollTo(0, 2000); };`,
  ),
  '/quiet': html(
    '<button id="go">Go</button>',
    `addEventListener('click', (e) => { e.stopImmediatePropagation(); log('went'); }, true);`,
  ),
  '/opener': html(
    `<button id="open" onclick="open('/inside', '_blank', 'width=300,height=300')">Open</button>`,
  ),
  '/inside': html('<button id="hello">Hello</button>'),
  '/secrets': html(
    `<div><label for="swapped">Password</label> <input id="swapped" type="password"></div>
     <button id="show">Show</button>
     <x-pass><template shadowrootmode="open">
       <label for="inner">Inner</label> <input id="inner" type="password"> <button id="reveal">Reveal</button>
     </template></x-pass>
     <label>PIN <input id="pin" style="-webkit-text-security:disc"></label>
     <label><input type="checkbox" id="protect"> Protect with <input type="password" id="with" aria-label="With"></label>`,
    `document.querySelector('#show').onclick = () => {
       const text = document.createElement('input');
       const { swapped } = window;
       text.id = 'swapped';
       text.value = swapped.value;
       swapped.replaceWith(text);
     };
     // It takes the last digit itself, and starts again.
     document.querySelector('#pin').onkeydown = (e) => {
       if (e.target.value.length === 3) { e.preventDefault(); e.target.value = ''; }
     };
     const inner = document.querySelector('x-pass').shadowRoot;
     inner.querySelector('#reveal').onclick = () => { inner.querySelector('#inner').type = 'text'; };`,
  ),
};

const press = async (page: Page, ...keys: readonly string[]): Promise<void> => {
  for (const key of keys) await page.keyboard.press(key);
};

const CITY = 'role=combobox[name="City"]';

const scenarios: Scenario[] = [
  // ────────── lists ──────────
  ...['/select-press', '/select-backdrop'].map((path) => ({
    name: `a choice in the list of ${path}`,
    path,
    act: async (page: Page) => {
      await page.locator('#city').click();
      await page.getByRole('option', { name: 'Rosario' }).click();
    },
    steps: [`click ${CITY}`, 'click role=option[name="Rosario"]'],
  })),
  ...['/select-press', '/select-backdrop'].map((path) => ({
    name: `the same with the keyboard, in ${path}`,
    path,
    act: async (page: Page) =>
      press(page, 'Tab', 'Space', 'ArrowDown', 'Enter', 'Space', 'r', 'Enter'),
    steps: ['Tab', 'Space', 'ArrowDown', 'Enter', 'Space', 'R', 'Enter'].map(
      (key) => `press ${key}`,
    ),
  })),
  {
    name: 'a choice made by typing on a list that is closed',
    path: '/select-press',
    act: async (page) => press(page, 'Tab', 'p'),
    steps: ['press Tab', 'press P'],
  },
  {
    name: 'a suggestion that goes away when it is pressed',
    path: '/suggestions',
    act: async (page) => {
      await page.locator('#city').click();
      await page.keyboard.type('a');
      await page.getByRole('option', { name: 'Paris' }).click();
      await page.locator('#next').click();
    },
    steps: [
      `click ${CITY}`,
      `type ${CITY} = "a"`,
      'click role=option[name="Paris"]',
      `click ${box('Next')}`,
    ],
  },
  {
    name: 'a suggestion reached with the arrows',
    path: '/suggestions',
    act: async (page) => {
      await page.locator('#city').click();
      await page.keyboard.type('a');
      await press(page, 'ArrowDown', 'ArrowDown', 'Enter');
    },
    steps: [
      `click ${CITY}`,
      `type ${CITY} = "a"`,
      'press ArrowDown',
      'press ArrowDown',
      'press Enter',
    ],
  },

  // ────────── text ──────────
  {
    name: 'paragraphs an editor makes itself are lines of its text',
    path: '/editors',
    act: async (page) => {
      await page.locator('#doc').click();
      await page.keyboard.type('one');
      await press(page, 'Enter', 'Enter');
      await page.keyboard.type('two  words');
      await press(page, 'Enter');
    },
    steps: [`click ${box('Doc')}`, `type ${box('Doc')} = "one\\n\\ntwo  words\\n"`],
  },
  {
    name: 'an editor that leaves nothing to the browser',
    path: '/own-editor',
    act: async (page) => {
      await page.locator('#post').click();
      await page.keyboard.type('one');
      await press(page, 'Enter');
      await page.keyboard.type('two');
    },
    steps: [`click ${box('Post')}`, `type ${box('Post')} = "one\\ntwo"`],
  },
  {
    name: 'Enter that sends what an editor holds',
    path: '/editors',
    act: async (page) => {
      await page.locator('#chat').click();
      await page.keyboard.type('hi');
      await press(page, 'Enter');
      await page.keyboard.type('bye');
    },
    steps: [
      `click ${box('Chat')}`,
      `type ${box('Chat')} = "hi"`,
      'press Enter',
      `type ${box('Chat')} = "bye"`,
    ],
  },
  {
    name: 'a line made with Shift, where Enter alone sends',
    path: '/chat',
    act: async (page) => {
      await page.locator('#chat').click();
      await page.keyboard.type('one');
      await press(page, 'Shift+Enter');
      await page.keyboard.type('two');
      await press(page, 'Enter');
    },
    steps: [`click ${box('Chat')}`, `paste ${box('Chat')} = "one\\ntwo"`, 'press Enter'],
  },
  {
    name: 'a tab in the text, where the key leaves the field',
    path: '/chat',
    act: async (page) => {
      await page.locator('#code').click();
      await press(page, 'ControlOrMeta+a', 'ArrowRight');
      await page.keyboard.type('X');
    },
    steps: [`click ${box('Code')}`, `clear ${box('Code')}`, `paste ${box('Code')} = "a\\tbX"`],
  },
  {
    name: 'more text than a step holds',
    path: '/chat',
    act: async (page) => {
      await page.locator('#chat').click();
      await page.keyboard.insertText('x'.repeat(100_001));
      await page.locator('#next').click();
    },
    steps: [`click ${box('Chat')}`, `type ${box('Chat')}`, `click ${box('Next')}`],
    notReplayed: 'the text is not in the recording',
  },
  {
    name: 'every tag, in a field that is emptied after each',
    path: '/tags',
    act: async (page, steps) => {
      await page.locator('#tags').click();
      await page.keyboard.type('red,');
      await expect.poll(() => steps().at(-1)).toBe(`type ${box('Tags')} = "red,"`);
      await page.keyboard.type('blue,green');
      await page.locator('#words').click();
      await page.keyboard.type('one,two');
    },
    steps: [
      `click ${box('Tags')}`,
      `type ${box('Tags')} = "red,"`,
      `type ${box('Tags')} = "blue,"`,
      `type ${box('Tags')} = "green"`,
      `click ${box('Words')}`,
      `type ${box('Words')} = "one"`,
      'press ,',
      `type ${box('Words')} = "two"`,
    ],
  },
  {
    name: 'the keys of an input method are part of the word',
    path: '/name',
    act: async (page) => {
      await page.locator('#name').click();
      const cdp = await page.context().newCDPSession(page);
      const enter = { key: 'Enter', code: 'Enter' };
      await cdp.send('Input.imeSetComposition', {
        text: 'にほん',
        selectionStart: 3,
        selectionEnd: 3,
      });
      await cdp.send('Input.dispatchKeyEvent', {
        ...enter,
        type: 'rawKeyDown',
        windowsVirtualKeyCode: 229,
      });
      await cdp.send('Input.insertText', { text: '日本' });
      await cdp.send('Input.dispatchKeyEvent', {
        ...enter,
        type: 'keyUp',
        windowsVirtualKeyCode: 13,
      });
    },
    steps: [`click ${box('Name')}`, `type ${box('Name')} = "日本"`],
  },
  {
    name: 'going back a field',
    path: '/name',
    act: async (page) => {
      await page.locator('#city').click();
      await press(page, 'Shift+Tab');
      await page.keyboard.type('Ada');
    },
    steps: [`click ${box('City')}`, 'press Shift+Tab', `type ${box('Name')} = "Ada"`],
  },

  // ────────── pointer ──────────
  {
    name: 'a click with a hand that moves, and not what the page makes of it',
    path: '/buttons',
    act: async (page) => {
      const at = await page.locator('#buy').boundingBox();
      if (!at) throw new Error('no button');
      await drag(page, [at.x + 60, at.y + 20], [at.x + 78, at.y + 24]);
    },
    steps: ['click role=button[name="Buy"]'],
  },
  {
    name: 'a drag by a handle that is a button',
    path: '/buttons',
    act: async (page) => {
      const at = await page.locator('#handle').boundingBox();
      if (!at) throw new Error('no handle');
      await drag(page, [at.x + 30, at.y + 15], [at.x + 130, at.y + 15]);
    },
    steps: [expect.stringMatching(/^drag role=button\[name="Move"\] -> point\(\d+, [\d.]+\)$/)],
  },
  {
    name: 'a double click',
    path: '/buttons',
    act: async (page) => {
      await page.locator('#file').dblclick();
    },
    steps: ['doubleClick text="report.pdf"'],
  },
  {
    name: 'a click with keys held says which',
    path: '/buttons',
    act: async (page) => {
      await page.locator('#docs').click({ modifiers: ['Shift', 'Alt'] });
      await page.locator('#all').click({ modifiers: ['Shift'] });
      await page.locator('#buy').click();
    },
    steps: [
      '[Shift+Alt] click role=link[name="Docs"]',
      '[Shift] check role=checkbox[name="All"]',
      'click role=button[name="Buy"]',
    ],
    notReplayed: 'no primitive holds a key during a click',
  },
  {
    name: 'a click the page stops as soon as it can',
    path: '/quiet',
    act: async (page) => {
      await page.locator('#go').click();
    },
    steps: ['click role=button[name="Go"]'],
  },
  {
    name: 'a click in a tab the page opened on the same site',
    path: '/opener',
    act: async (page) => {
      const popup = page.waitForEvent('popup');
      await page.locator('#open').click();
      await (await popup).locator('#hello').click();
    },
    steps: ['click role=button[name="Open"]', '[popup] click role=button[name="Hello"]'],
  },

  // ────────── scrolling ──────────
  {
    name: 'the wheel on a page that scrolls in its place',
    path: '/scrolling',
    act: async (page, steps) => {
      await page.mouse.move(400, 400);
      await page.mouse.wheel(0, 800);
      await expect.poll(() => page.evaluate(() => scrollY)).toBe(800);
      await expect.poll(() => steps().at(-1)).toBe('scroll to:800');
      // This one is the page's, however soon after the wheel.
      await page.mouse.wheel(0, 100);
      await expect.poll(() => page.evaluate(() => scrollY)).toBe(900);
      await page.locator('#top').click();
      await expect.poll(() => page.evaluate(() => scrollY)).toBe(2000);
    },
    steps: ['scroll to:800', 'scroll to:900', 'click role=button[name="Down"]'],
  },
  {
    name: 'a panel inside a web component',
    path: '/scrolling',
    act: async (page, steps) => {
      await page.locator('#list').hover();
      await page.mouse.wheel(0, 300);
      await expect.poll(() => steps().at(-1)).toBe('scroll to:300 in #list');
    },
    steps: ['scroll to:300 in #list'],
    notReplayed: '`within` reaches replay and codegen with another change',
  },

  // ────────── secrets ──────────
  {
    name: 'a password the page shows in another field',
    path: '/secrets',
    act: async (page) => {
      await page.locator('#swapped').click();
      await page.keyboard.type('hunt');
      await page.locator('#show').click();
      await page.locator('#swapped').click();
      await press(page, 'End');
      await page.keyboard.type('er2');
    },
    steps: [
      `click ${box('Password')}`,
      `type ${box('Password')}`,
      'click role=button[name="Show"]',
      `click ${box('Password')}`,
      `clear ${box('Password')}`,
      `type ${box('Password')}`,
    ],
    notReplayed: 'the value is not recorded',
  },
  {
    name: 'a password in a web component, shown before anything is typed',
    path: '/secrets',
    act: async (page) => {
      await page.locator('#reveal').click();
      await page.locator('#inner').click();
      await page.keyboard.type('hunter2');
    },
    steps: ['click role=button[name="Reveal"]', `click ${box('Inner')}`, `type ${box('Inner')}`],
    notReplayed: 'the value is not recorded',
  },
  {
    name: 'a PIN behind dots, and a password in the label of something else',
    path: '/secrets',
    act: async (page) => {
      await page.locator('#pin').click();
      await page.keyboard.type('1234');
      await page.locator('#with').click();
      await page.keyboard.type('hunter2');
      await page.locator('#protect').click();
    },
    steps: [
      `click ${box('PIN')}`,
      `type ${box('PIN')}`,
      `click ${box('With')}`,
      `type ${box('With')}`,
      'check #protect',
    ],
    notReplayed: 'the values are not recorded',
  },
];

describe('recording pages with controls of their own', () => {
  playScenarios(pages, scenarios);
});
