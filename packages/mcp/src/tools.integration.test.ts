import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, serve, type TestServer, type TestSite, temporaryFolder } from './testing';

const HOME = `<title>Home</title>
<style>#tall { height: 3000px }</style>
<h1>Welcome</h1>
<button id="b" oncontextmenu="log('context')" ondblclick="log('double')" onclick="log('click')"
  onmouseenter="log('enter')">Go</button>
<input id="name" aria-label="Name"><input id="terms" type="checkbox" aria-label="Terms">
<select id="size"><option value="s">S</option><option value="m">M</option></select>
<input id="file" type="file">
<p id="copy">Some text to read</p>
<a id="two" href="/two" data-kind="internal">Two</a>
<div id="card" style="width:40px;height:40px;background:#ccc"></div>
<ol id="log"></ol>
<div id="tall"></div>
<script>
  const log = (what) => { document.querySelector('#log').append(what + ' ') }
  console.error('from the page')
  fetch('/missing')
</script>`;

let site: TestSite;
let server: TestServer;
let uploadDir: string;

beforeAll(async () => {
  site = await serve({ '/': HOME, '/two': '<title>Two</title><p>second page</p>' });
  uploadDir = await temporaryFolder();
  await writeFile(join(uploadDir, 'photo.png'), 'x');
  server = await connect({ uploadDir });
});
afterAll(async () => {
  await server.close();
  await rm(uploadDir, { recursive: true, force: true });
  await site.close();
});

/**
 * One call to every tool, in an order that makes sense as a session. The
 * point is that the schema, the handler and the browser fit together; what
 * each behaviour means in detail is covered elsewhere.
 */
const CALLS: [tool: string, args: Record<string, unknown>, answer: RegExp | string][] = [
  ['human_list_sessions', {}, 'no open sessions'],
  ['human_browser_info', {}, /Mode: ephemeral[\s\S]*Browser running: no/],
  ['human_enable_persistence', { profile: 'not a name' }, 'not a valid profile name'],
  ['human_goto', { url: '{site}/' }, 'navigated to {site}/'],
  ['human_waitForLoadState', { state: 'networkidle' }, 'reached "networkidle" at {site}/'],
  ['human_page_info', {}, /url: {site}\/\ntitle: Home/],
  ['human_set_viewport', { width: 900, height: 700 }, 'viewport set to 900×700'],
  ['human_set_personality', { personality: 'precise' }, 'personality to precise'],
  ['human_set_speed', { speed: 'fast' }, 'speed to fast'],
  ['human_emulate_media', { colorScheme: 'dark' }, 'prefers-color-scheme: dark'],
  ['human_start_recording', { name: 'tour', video: false }, 'recording started ("tour")'],
  ['human_click', { selector: '#b' }, 'clicked #b'],
  ['human_rightClick', { selector: '#b' }, 'right-clicked #b'],
  ['human_doubleClick', { selector: '#b' }, 'double-clicked #b'],
  ['human_hover', { selector: '#b' }, 'hovered #b'],
  ['human_get_text', { selector: '#log' }, /enter .*click .*context .*double/],
  ['human_move', { x: 300, y: 200 }, 'moved to (300, 200)'],
  ['human_drag', { fromSelector: '#card', toX: 200, toY: 300 }, 'dragged #card → (200, 300)'],
  ['human_type', { selector: '#name', value: 'ada' }, 'typed 3 chars into #name'],
  ['human_clear', { selector: '#name' }, 'cleared #name'],
  ['human_paste', { selector: '#name', value: 'grace' }, 'pasted 5 chars into #name'],
  ['human_press', { key: 'Tab' }, 'pressed Tab'],
  ['human_check', { selector: '#terms' }, 'checked #terms'],
  ['human_outline', {}, /textbox "Name": grace\n- checkbox "Terms" \[checked\]/],
  ['human_uncheck', { selector: '#terms' }, 'unchecked #terms'],
  ['human_selectOption', { selector: '#size', values: 'm' }, 'selected "m" in #size'],
  ['human_selectText', { selector: '#copy', text: 'to read' }, 'selected "to read" in #copy'],
  [
    'human_selectText',
    { selector: '#copy', text: 'nowhere' },
    '"nowhere" is not in #copy, so all of its text was selected instead',
  ],
  ['human_read', { selector: '#copy' }, /read 4 words \(prose\) over \d+ms/],
  ['human_scroll', { target: '#two', block: 'center' }, /scrolled \d+ → \d+/],
  ['human_upload', { selector: '#file', files: 'photo.png' }, 'uploaded 1 file(s) to #file'],
  ['human_stop_recording', { filenames: ['tour.json'] }, /saved recording to:\n.*tour\.json/],
  ['human_screenshot', { filename: 'home.png' }, /captured viewport of {site}[\s\S]*home\.png/],
  ['human_page_text', {}, 'Some text to read'],
  ['human_get_attribute', { selector: '#two', attribute: 'data-kind' }, 'data-kind="internal"'],
  ['human_get_html', { selector: '#copy' }, '<p id="copy">Some text to read</p>'],
  ['human_console_messages', { onlyErrors: true }, '[error] from the page'],
  ['human_network_requests', { onlyFailures: true }, '404 GET {site}/missing [fetch]'],
  ['human_click', { selector: '#two' }, 'clicked #two'],
  ['human_waitForURL', { url: '**/two' }, 'the page is at {site}/two'],
  ['human_goBack', {}, 'went back; the page is at {site}/'],
  ['human_goForward', {}, 'went forward; the page is at {site}/two'],
  ['human_reload', {}, 'reloaded at {site}/two'],
  ['human_create_session', { id: 'other', speed: 'instant', seed: 7 }, 'created session "other"'],
  ['human_close_session', { id: 'other' }, 'closed session "other"'],
  ['human_restart_browser', {}, 'Browser closed.'],
];

describe('every tool, through the protocol', () => {
  it('answers a call', async () => {
    for (const [tool, args, expected] of CALLS) {
      const filled = JSON.parse(JSON.stringify(args).replaceAll('{site}', site.url));
      const { text, isError } = await server.call(tool, filled);
      const what = `${tool} ${JSON.stringify(args)}`;
      if (typeof expected === 'string') {
        expect(text, what).toContain(expected.replaceAll('{site}', site.url));
      } else {
        expect(text, what).toMatch(new RegExp(expected.source.replaceAll('{site}', site.url)));
      }
      expect(isError, what).toBe(tool === 'human_enable_persistence');
    }
  });

  it('is really every tool', async () => {
    const { tools } = await server.client.listTools();
    const called = new Set(CALLS.map(([tool]) => tool));
    expect(tools.map(({ name }) => name).filter((name) => !called.has(name))).toEqual([]);
  });
});
