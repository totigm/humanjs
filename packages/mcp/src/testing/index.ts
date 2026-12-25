/**
 * What the integration tests share: a server reached through the real MCP
 * protocol, driving a real Chromium, on pages served from this machine.
 *
 * Tests talk to the server the way a client does, by calling tools. That is
 * the only place where a schema, a handler, the session behind it and the
 * browser are all exercised together.
 */

import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { McpEnv } from '../env';
import { createServer } from '../server';
import { SessionManager } from '../session-manager';

export interface ToolAnswer {
  /** Every text block of the answer, joined. */
  readonly text: string;
  readonly isError: boolean;
  readonly content: CallToolResult['content'];
}

export type CallTool = (name: string, args?: Record<string, unknown>) => Promise<ToolAnswer>;

export interface TestServer {
  readonly client: Client;
  readonly sessions: SessionManager;
  /** Calls a tool; a failed call comes back with `isError`, as it does for an agent. */
  readonly call: CallTool;
  readonly outputDir: string;
  close(): Promise<void>;
}

/** Connects a client to a server configured with `env` on top of fast defaults. */
export async function connect(env: Partial<McpEnv> = {}): Promise<TestServer> {
  const outputDir = await temporaryFolder();
  const resolved: McpEnv = {
    personality: 'careful',
    speed: 'instant',
    headless: true,
    outputDir,
    uploadDir: null,
    allowFileUrls: false,
    viewport: { width: 800, height: 600 },
    autoInstall: false,
    actionTimeoutMs: 5000,
    browser: { mode: 'ephemeral' },
    channel: undefined,
    ...env,
  };
  const sessions = new SessionManager(resolved);
  const server = createServer({ sessions, env: resolved });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'integration-tests', version: '0.0.0' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return {
    client,
    sessions,
    call: toolCaller(client),
    outputDir: resolved.outputDir,
    async close() {
      await client.close();
      await sessions.shutdown();
      await rm(outputDir, { recursive: true, force: true });
    },
  };
}

export function toolCaller(client: Client): CallTool {
  return async (name, args = {}) => {
    const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
    const text = result.content.flatMap((block) => (block.type === 'text' ? [block.text] : []));
    return { text: text.join('\n'), isError: result.isError ?? false, content: result.content };
  };
}

/** A new folder, by its real path (macOS's temp folder is behind a symlink). */
export async function temporaryFolder(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), 'humanjs-mcp-test-')));
}

export interface TestSite {
  readonly url: string;
  close(): Promise<void>;
}

/** Serves `pages`, a map from path to HTML, on a free local port. */
export async function serve(pages: Readonly<Record<string, string>>): Promise<TestSite> {
  const http = createHttpServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    const body = pages[pathname];
    response.writeHead(body === undefined ? 404 : 200, { 'content-type': 'text/html' });
    response.end(body ?? 'not found');
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(http.address() as AddressInfo).port}`,
    close: () =>
      new Promise((resolve) => {
        http.closeAllConnections();
        http.close(() => resolve());
      }),
  };
}
