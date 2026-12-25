import { type ChildProcessWithoutNullStreams, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Timeline } from '@humanjs/playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import pkg from '../package.json' with { type: 'json' };
import { type CallTool, serve, type TestSite, temporaryFolder, toolCaller } from './testing';

/**
 * The published binary, spawned the way an MCP client spawns it. What is
 * checked here is what only exists there: the build, the stdio transport,
 * and how the process ends.
 */
const BIN = fileURLToPath(new URL('../dist/index.js', import.meta.url));

let site: TestSite;
let outputDir: string;
let client: Client;
let transport: StdioClientTransport;
let call: CallTool;

beforeEach(async () => {
  if (!existsSync(BIN))
    throw new Error('Build the package first: pnpm --filter @humanjs/mcp build');
  site = await serve({ '/': '<title>Home</title><button id="b">Go</button>' });
  outputDir = await temporaryFolder();
  transport = new StdioClientTransport({
    command: process.execPath,
    args: [BIN],
    env: {
      ...(process.env as Record<string, string>),
      HUMANJS_HEADLESS: 'true',
      HUMANJS_SPEED: 'instant',
      HUMANJS_OUTPUT_DIR: outputDir,
    },
  });
  client = new Client({ name: 'integration-tests', version: '0.0.0' });
  await client.connect(transport);
  call = toolCaller(client);
});
afterEach(async () => {
  for (const pid of server.pids) if (isRunning(pid)) process.kill(pid, 'SIGKILL');
  server.pids = [];
  await client.close();
  await site.close();
  await rm(outputDir, { recursive: true, force: true });
});

/** The server and everything it started, so a leftover can be told by name. */
const server = {
  pids: [] as number[],
  snapshot(): number[] {
    const children = new Map<number, number[]>();
    const table = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' });
    for (const line of table.trim().split('\n')) {
      const [pid, ppid] = line.trim().split(/\s+/).map(Number) as [number, number];
      children.set(ppid, [...(children.get(ppid) ?? []), pid]);
    }
    const family = [transport.pid as number];
    for (const pid of family) family.push(...(children.get(pid) ?? []));
    server.pids = family;
    return family;
  },
};

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function expectAllGone(pids: readonly number[]): Promise<void> {
  await vi.waitFor(() => expect(pids.filter(isRunning)).toEqual([]), {
    // It may have a video to finish first, on a machine that is busy with others.
    timeout: 40_000,
    interval: 50,
  });
}

describe('the built server', () => {
  it('introduces itself with its real version and lists its tools', async () => {
    expect(client.getServerVersion()).toMatchObject({ name: 'humanjs-mcp', version: pkg.version });
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).toContain('human_click');
  });

  it('exits, taking the browser along, when the client closes its stdin', async () => {
    await call('human_goto', { url: site.url });
    const family = server.snapshot();
    expect(family.length).toBeGreaterThan(1);
    pipesOf(transport).stdin.end();
    await expectAllGone(family);
  });

  it('exits when the client disconnects while the browser is still starting', async () => {
    const early = call('human_goto', { url: site.url }).catch(() => undefined);
    await vi.waitFor(() => expect(server.snapshot().length).toBeGreaterThan(1));
    pipesOf(transport).stdin.end();
    await expectAllGone(server.snapshot());
    await client.close();
    await early;
  });

  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
    'saves an open recording on %s',
    async (signal) => {
      await call('human_goto', { url: site.url });
      await call('human_start_recording', { name: 'demo', quality: 'fast' });
      await call('human_click', { selector: '#b' });
      const family = server.snapshot();
      process.kill(transport.pid as number, signal);
      // Clients send more than one, and the later ones must not cut it short.
      setTimeout(
        () => isRunning(family[0] as number) && process.kill(family[0] as number, signal),
        20,
      );
      await expectAllGone(family);
      const files = (await readdir(outputDir)).sort();
      expect(files.map((name) => name.replace(/-\d+/, '-N'))).toEqual([
        'demo-N.json',
        'demo-N.mp4',
      ]);
      const timeline = JSON.parse(await readFile(join(outputDir, files[0] as string), 'utf8'));
      expect((timeline as Timeline).events.map(({ type }) => type)).toEqual(['click']);
    },
  );

  it.each([
    ['stopped', 'human_stop_recording', { filenames: ['demo.mp4'] }, ['demo.mp4']],
    ['closed', 'human_close_session', { id: 'default' }, ['demo-N.json', 'demo-N.mp4']],
    ['restarted', 'human_restart_browser', {}, ['demo-N.json', 'demo-N.mp4']],
  ])(
    'finishes writing a recording that was %s when the client left',
    async (_, tool, args, files) => {
      await call('human_goto', { url: site.url });
      await call('human_start_recording', { name: 'demo', quality: 'fast' });
      await call('human_click', { selector: '#b' });
      const family = server.snapshot();
      const stopping = call(tool, args).catch(() => undefined);
      // The timeline is the first thing to reach the folder, before encoding.
      await vi.waitFor(async () => expect(await readdir(outputDir)).not.toEqual([]), {
        interval: 5,
      });
      // Not a goodbye this time: both pipes break, as when the client crashes.
      pipesOf(transport).stdout.destroy();
      pipesOf(transport).stdin.destroy();
      await expectAllGone(family);
      const written = (await readdir(outputDir)).sort();
      expect(written.map((name) => name.replace(/-\d+/, '-N'))).toEqual(files);
      await client.close();
      await stopping;
    },
  );
});

/**
 * The client's ends of the pipes. The SDK only offers a full close, which
 * goes on to send signals and would hide a server that ignores the rest.
 */
function pipesOf(transport: StdioClientTransport) {
  const { _process } = transport as unknown as { _process: ChildProcessWithoutNullStreams };
  return { stdin: _process.stdin, stdout: _process.stdout };
}
