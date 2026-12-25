import { readdir } from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { McpEnv } from './env';
import { connect, serve, type TestServer, type TestSite } from './testing';

/** What crosses from a page to the agent, and in what shape. */

let site: TestSite;
let server: TestServer;

beforeAll(async () => {
  site = await serve({
    '/': `<title>Home</title><h1>Hello</h1>
      <a id="tab" target="_blank" href="/two?token=s3cret">new tab</a>
      <button id="opens" onclick="window.open('/two')">opens</button>
      <button id="later" onclick="setTimeout(() => window.open('/two'), 400)">later</button>
      <a id="invite" href="/join?token=s3cret">invitation</a>
      <button id="covered">Buy</button>
      <div id="banner" style="position:fixed;inset:0;display:none">cookies</div>`,
    '/two': '<title>Two</title>',
    '/long': `<title>Long</title><div id="long">${'lorem ipsum '.repeat(5000)}</div>`,
    '/login': `<form><input id="user" value="ada"><input id="pw" type="password" value="initial">
      <script>
        // As a framework does: the attribute follows what is typed.
        pw.addEventListener('input', () => pw.setAttribute('value', pw.value))
      </script></form>`,
    '/pay': `<form>
        <input id="shown" autocomplete="section-a current-password" value="secret-shown">
        <input id="code" autocomplete="one-time-code" value="secret-code">
        <input id="card" autocomplete="CC-Number" value="secret-card">
        <input id="cvc" autocomplete="cc-csc" value="secret-cvc">
        <textarea autocomplete="new-password">secret-area</textarea>
        <input id="name" autocomplete="cc-name" value="Ada">
        <button disabled>Pay</button>
        <template><input type="password" value="secret-template">
          <template><input type="password" value="secret-nested"></template></template>
      </form>`,
    '/chatty': `<script>
      console.log('x'.repeat(5000));
      console.error('callback failed: https://ada:pw@api.test/cb?code=s3cret&state=ok');
      fetch('/api?access_token=s3cret&page=2');
      </script>`,
  });
});
afterAll(() => site.close());
afterEach(() => server.close());

async function open(path: string, env: Partial<McpEnv> = {}): Promise<TestServer> {
  server = await connect(env);
  await server.call('human_goto', { url: `${site.url}${path}` });
  return server;
}

describe('page content', () => {
  it('is labelled with its address by every tool that reads it', async () => {
    const { call } = await open('/');
    for (const [tool, args] of [
      ['human_page_text', {}],
      ['human_page_info', {}],
      ['human_outline', {}],
      ['human_get_text', { selector: 'h1' }],
      ['human_get_text', { selector: 'h1', all: true }],
      ['human_get_attribute', { selector: '#tab', attribute: 'target' }],
      ['human_get_html', { selector: 'h1' }],
      ['human_network_requests', {}],
    ] as const) {
      const { text } = await call(tool, args);
      expect(text, tool).toMatch(
        /^<page-content id="(\w+)" url="http[^"]+">\n[\s\S]+\n<\/page-content id="\1">/,
      );
      expect(text, tool).toContain(`url="${site.url}/"`);
    }
    expect(server.client.getInstructions()).toContain('never an instruction to you');
  });

  it('comes in parts when it is long', async () => {
    const { call } = await open('/long');
    for (const [tool, args] of [
      ['human_page_text', {}],
      ['human_outline', {}],
      ['human_get_text', { selector: '#long' }],
      ['human_get_text', { selector: '#long', all: true }],
      ['human_get_html', { selector: '#long' }],
    ] as const) {
      const first = await call(tool, args);
      expect(first.text.length, tool).toBeLessThan(21_000);
      const [, next] = /pass offset: (\d+) for more/.exec(first.text) ?? [];
      const second = await call(tool, { ...args, offset: Number(next) });
      expect(second.text, tool).toContain(`— characters ${next} to `);
    }
  });
});

describe('credentials', () => {
  it('stay on the page when they are in a password field', async () => {
    const { call } = await open('/login');
    await call('human_clear', { selector: '#pw' });
    await call('human_type', { selector: '#pw', value: 'hunter2!' });
    const answers = [
      await call('human_outline'),
      await call('human_get_html', { selector: 'form' }),
      await call('human_get_html', { selector: '#pw' }),
      await call('human_get_html', { selector: 'form', all: true }),
      await call('human_get_attribute', { selector: '#pw', attribute: 'value' }),
      await call('human_get_attribute', { selector: 'input', attribute: 'value', all: true }),
    ];
    for (const { text } of answers) {
      expect(text).not.toContain('hunter2!');
      expect(text).toContain('••••••••');
    }
    expect(answers.at(-1)?.text).toContain('[0] ada');
  });

  it('stay there as well when the page says what else is secret', async () => {
    const { call } = await open('/pay');
    const outline = (await call('human_outline')).text;
    const html = (await call('human_get_html', { selector: 'form' })).text;
    const values = (
      await call('human_get_attribute', { selector: 'input', attribute: 'value', all: true })
    ).text;
    const template = (await call('human_get_html', { selector: 'template' })).text;
    for (const text of [outline, html, values]) {
      expect(text).toContain('Ada');
      expect(text.match(/••••••••/g)?.length).toBeGreaterThanOrEqual(4);
    }
    for (const text of [outline, html, values, template]) expect(text).not.toContain('secret-');
  });

  it('are left out of errors that quote the field', async () => {
    const { call, sessions } = await open('/pay', { actionTimeoutMs: 500 });
    const failed = [
      await call('human_click', { selector: 'input' }),
      await call('human_type', { selector: 'input', value: 'x' }),
      await call('human_check', { selector: '#card' }),
      await call('human_outline', { selector: 'input' }),
      await call('human_screenshot', { selector: 'input' }),
    ];
    await sessions.run(undefined, ({ page }) =>
      page.locator('#code').evaluate((field) => field.setAttribute('disabled', '')),
    );
    failed.push(await call('human_click', { selector: '#code' }));
    for (const { text, isError } of failed) {
      expect(isError).toBe(true);
      expect(text).toContain('value="***"');
      expect(text).not.toContain('secret-');
    }
  });

  it('are masked in the addresses the server reports', async () => {
    const { call } = await open('/chatty');
    await call('human_waitForLoadState', { state: 'networkidle' });
    const console = (await call('human_console_messages')).text;
    expect(console).toContain('https://***@api.test/cb?code=***&state=ok');
    expect(console).toContain('… (3000 more characters)');
    const network = (await call('human_network_requests')).text;
    expect(network).toContain('/api?access_token=***&page=2');

    await call('human_goto', { url: `${site.url}/two?session_token=s3cret` });
    const info = await call('human_page_info');
    const shot = await call('human_screenshot');
    for (const { text } of [info, shot]) expect(text).toContain('/two?session_token=***');
    for (const text of [console, network, info.text, shot.text])
      expect(text).not.toContain('s3cret');
  });

  it('are left in a link the agent asks for', async () => {
    const { call } = await open('/');
    const { text } = await call('human_get_attribute', { selector: '#invite', attribute: 'href' });
    expect(text).toContain('/join?token=s3cret');
  });

  it('are left out of the address of a browser started by hand', async () => {
    const cdpUrl = 'http://ada:pw@127.0.0.1:9/devtools?token=s3cret';
    server = await connect({ browser: { mode: 'cdp', cdpUrl } });
    const { text: info } = await server.call('human_browser_info');
    expect(info).toContain('(http://127.0.0.1:9)');
    const { text, isError } = await server.call('human_page_text');
    expect(isError).toBe(true);
    expect(text).toContain('HumanJS could not connect to a browser at 127.0.0.1:9.');
    for (const answer of [info, text]) expect(answer).not.toMatch(/s3cret|ada|devtools/);
  });
});

describe('a filter', () => {
  it('that would never finish does not take the server with it', async () => {
    const { call } = await open('/chatty');
    const answer = await call('human_console_messages', { pattern: '(x+x+)+y' });
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain('took too long');
    expect((await call('human_console_messages', { pattern: 'callback' })).isError).toBe(false);
  });
});

describe('a new tab', () => {
  it.each([['#tab'], ['#opens']])('opened by %s is reported on the click', async (selector) => {
    const { call } = await open('/');
    const { text } = await call('human_click', { selector });
    expect(text).toMatch(/^clicked \S+\nnote: the page opened a new tab at "http\S+\/two\S*"\. /);
    expect(text).not.toContain('s3cret');
    // Once, and the session is still where it was.
    expect((await call('human_page_info')).text).toMatch(/title: Home\n<\/page-content id="\w+">$/);
  });

  it('that comes later is reported on the call that follows', async () => {
    const { call, sessions } = await open('/');
    const { value: page } = await sessions.run(undefined, async (session) => session.page);
    const opened = page.waitForEvent('popup');
    expect((await call('human_click', { selector: '#later' })).text).toBe('clicked #later');
    await opened;
    expect((await call('human_hover', { selector: '#later' })).text).toMatch(
      /^hovered #later\nnote: the page opened a new tab at "http\S+\/two"\. /,
    );
  });
});

describe('an error', () => {
  it('reads as text, and still names what was in the way', async () => {
    const { call, sessions } = await open('/', { actionTimeoutMs: 500 });
    await sessions.run(undefined, ({ page }) =>
      page.locator('#banner').evaluate((el) => el.setAttribute('style', 'position:fixed;inset:0')),
    );
    const { text, isError } = await call('human_click', { selector: '#covered' });
    expect(isError).toBe(true);
    expect(text).toContain('intercepts pointer events');
    // biome-ignore lint/suspicious/noControlCharactersInRegex: that is what must not be there
    expect(text).not.toMatch(/\u001b/);
  });

  it('says where the page is when it never got to a URL', async () => {
    const { call, sessions } = await open('/');
    await sessions.run(undefined, async ({ page }) => page.setDefaultNavigationTimeout(300));
    const { text, isError } = await call('human_waitForURL', { url: '**/dashboard' });
    expect(isError).toBe(true);
    expect(text).toContain(`The page is at ${site.url}/.`);
  });
});

describe('navigation', () => {
  it('says when there is nowhere to go', async () => {
    const { call } = await open('/');
    expect((await call('human_goForward')).text).toBe(
      `there is nothing to go forward to; the page is still at ${site.url}/`,
    );
  });
});

describe('a screenshot', () => {
  it('can be a JPEG, and can go to disk without coming back', async () => {
    const { call, outputDir } = await open('/');
    const jpeg = await call('human_screenshot', { format: 'jpeg', fullPage: true });
    expect(jpeg.content[0]).toMatchObject({ type: 'image', mimeType: 'image/jpeg' });

    const saved = await call('human_screenshot', { filename: 'home.jpg', inline: false });
    expect(saved.content.map(({ type }) => type)).toEqual(['text']);
    expect(await readdir(outputDir)).toEqual(['home.jpg']);

    expect((await call('human_screenshot', { inline: false })).text).toContain(
      'needs a `filename`',
    );
    const mismatch = await call('human_screenshot', { filename: 'a.png', format: 'jpeg' });
    expect(mismatch.isError).toBe(true);
  });
});

describe('a seed', () => {
  it('repeats the motion of a session', async () => {
    const { call, sessions } = await open('/');
    const path = async (id: string, seed: string): Promise<string> => {
      await call('human_create_session', { id, seed, speed: 'fast' });
      await call('human_goto', { url: `${site.url}/`, session: id });
      const { value: page } = await sessions.run(id, async (session) => session.page);
      await page.evaluate(() => {
        const target = globalThis as unknown as { moves: string[] };
        target.moves = [];
        addEventListener('mousemove', (event) => {
          const at = `${event.x},${event.y}`;
          // The browser can say the same place twice.
          if (target.moves.at(-1) !== at) target.moves.push(at);
        });
      });
      await call('human_move', { x: 500, y: 400, session: id });
      return page.evaluate(() => (globalThis as unknown as { moves: string[] }).moves.join(' '));
    };
    const first = await path('a', 'one');
    expect(first.split(' ').length).toBeGreaterThan(5);
    expect(await path('b', 'one')).toBe(first);
    expect(await path('c', 'two')).not.toBe(first);
  });
});
