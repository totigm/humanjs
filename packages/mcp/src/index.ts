/**
 * @humanjs/mcp — Model Context Protocol server for HumanJS.
 *
 * Exposes humanized browser automation primitives as MCP tools so AI
 * agents (Claude Desktop, Claude Code, Cursor, Codex, Cline, …) can drive
 * a Playwright browser with realistic motion, typing, reading dwell, and
 * everything else `@humanjs/playwright` provides.
 *
 * The bin entry (`humanjs-mcp` after install) speaks stdio MCP — the
 * lingua franca every desktop AI client supports.
 *
 * Configuration (e.g. in `~/.claude.json`, `.mcp.json`, `.cursor/mcp.json`):
 *
 * ```jsonc
 * {
 *   "mcpServers": {
 *     "humanjs": {
 *       "command": "npx",
 *       "args": ["-y", "@humanjs/mcp"],
 *       "env": { "HUMANJS_PERSONALITY": "careful" }
 *     }
 *   }
 *  }
 * ```
 */

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { readEnv } from './env';
import { createServer } from './server';
import { SessionManager } from './session-manager';

async function main(): Promise<void> {
  const env = readEnv();
  const sessions = new SessionManager(env);
  const server = createServer({ sessions, env });

  // One orderly exit for every way a client can leave: it closes our stdin
  // (what the MCP spec asks for), it signals us, or it dies and the next
  // write to stdout fails. They tend to arrive in a row, a few seconds
  // apart, so the ones after the first must not cut the first one short: it
  // may be saving a recording.
  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    sessions.shutdown().then(
      () => process.exit(0),
      (error) => fail(error),
    );
  };
  process.stdin.on('end', stop);
  process.stdin.on('close', stop);
  process.stdout.on('error', stop);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, stop);

  await server.connect(new StdioServerTransport());
}

function fail(error: unknown): never {
  // MCP servers communicate over stdout — never log there. stderr is the
  // only safe channel for diagnostics; clients surface it as server-side
  // errors.
  console.error('[humanjs-mcp] fatal:', error);
  process.exit(1);
}

main().catch(fail);
