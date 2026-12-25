import { readFile } from 'node:fs/promises';
import { createHuman } from '@humanjs/playwright';
import type { Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, type TestServer } from './testing';

/**
 * The tools mirror the library's `Human`, so an agent can do what a script
 * can. Nothing else keeps the two together, nor the README with either: this
 * fails when one of the three moves alone, and the lists below are where a
 * difference is explained.
 */

/** Methods whose tool is not simply `human_<method>`. */
const NAMED_DIFFERENTLY: Record<string, string> = {
  record: 'human_start_recording', // with human_stop_recording: a tool cannot take a callback
  content: 'human_get_html', // asks for a region; a whole page of HTML is rarely what is needed
  pageText: 'human_page_text',
  setViewportSize: 'human_set_viewport',
  emulateMedia: 'human_emulate_media',
  url: 'human_page_info',
  title: 'human_page_info',
};

/** Methods with no tool, and why. */
const NOT_EXPOSED: Record<string, string> = {
  sleep: 'an agent has nothing to pace by waiting; human_read is the pause that means something',
  pdf: 'reliable only in a headless browser, which is not how this server usually runs',
};

/** Tools with no method, and why. */
const TOOL_ONLY: Record<string, string> = {
  human_stop_recording: 'the other half of human.record()',
  human_get_text: 'a script reads through its own page object',
  human_get_attribute: 'a script reads through its own page object',
  human_console_messages: 'a script subscribes to page events',
  human_network_requests: 'a script subscribes to page events',
  human_create_session: 'a script creates its own contexts',
  human_close_session: 'a script closes its own contexts',
  human_list_sessions: 'a script knows its own sessions',
  human_set_personality: 'an option of createHuman()',
  human_set_speed: 'an option of createHuman()',
  human_browser_info: 'a script launches its own browser',
  human_enable_persistence: 'a script launches its own browser',
  human_restart_browser: 'a script launches its own browser',
};

let server: TestServer;
let methods: string[];
let tools: string[];

beforeAll(async () => {
  const human = await createHuman({} as Page, { cursor: false });
  methods = Object.entries(human).flatMap(([name, value]) =>
    typeof value === 'function' ? [name] : [],
  );
  server = await connect();
  tools = (await server.client.listTools()).tools.map(({ name }) => name);
});
afterAll(() => server.close());

const toolFor = (method: string) => NAMED_DIFFERENTLY[method] ?? `human_${method}`;

describe('tool parity', () => {
  it('has a tool for every Human method, or a reason not to', () => {
    const missing = methods.filter(
      (method) => !(method in NOT_EXPOSED) && !tools.includes(toolFor(method)),
    );
    expect(missing).toEqual([]);
  });

  it('has a Human method behind every tool, or a reason not to', () => {
    const mirrored = methods.map(toolFor);
    expect(tools.filter((tool) => !(tool in TOOL_ONLY) && !mirrored.includes(tool))).toEqual([]);
  });

  it('explains only differences that exist', () => {
    const known = new Set(methods);
    const stale = [
      ...Object.keys(NAMED_DIFFERENTLY).filter((method) => !known.has(method)),
      ...Object.keys(NOT_EXPOSED).filter(
        (method) => !known.has(method) || tools.includes(toolFor(method)),
      ),
      ...Object.keys(TOOL_ONLY).filter((tool) => !tools.includes(tool)),
    ];
    expect(stale).toEqual([]);
  });

  it('lists every tool in the README, once, and no other', async () => {
    const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
    const rows = [...readme.matchAll(/^\| `(human_\w+)` \|/gm)].map(([, name]) => name);
    expect(rows.sort()).toEqual([...tools].sort());
  });
});

describe('tool annotations', () => {
  it('says of every tool what it can do', async () => {
    const { tools: listed } = await server.client.listTools();
    for (const { name, annotations } of listed) {
      expect(annotations, name).toEqual({
        readOnlyHint: expect.any(Boolean),
        destructiveHint: expect.any(Boolean),
        idempotentHint: expect.any(Boolean),
        openWorldHint: expect.any(Boolean),
      });
    }
  });

  it('calls read-only exactly the tools a client may run without asking', async () => {
    const { tools: listed } = await server.client.listTools();
    const readOnly = listed.flatMap(({ name, annotations }) =>
      annotations?.readOnlyHint ? [name] : [],
    );
    // human_screenshot is not here: it can write to the disk.
    expect(readOnly.sort()).toEqual([
      'human_browser_info',
      'human_console_messages',
      'human_get_attribute',
      'human_get_html',
      'human_get_text',
      'human_list_sessions',
      'human_network_requests',
      'human_outline',
      'human_page_info',
      'human_page_text',
      'human_waitForLoadState',
      'human_waitForURL',
    ]);
  });
});
