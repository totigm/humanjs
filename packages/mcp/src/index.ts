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
import { SessionManager } from './session';

async function main(): Promise<void> {
  const env = readEnv();
  const sessions = new SessionManager(env);
  const server = createServer({ sessions, env });

  // Shutdown: when the MCP client disconnects (stdio EOF) or the process
  // gets a signal, tear down browsers cleanly so we don't leak chrome
  // processes on the user's machine.
  const shutdown = async (): Promise<void> => {
    try {
      await sessions.closeAll();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  // MCP servers communicate over stdout — never log there. stderr is the
  // only safe channel for diagnostics; clients surface it as server-side
  // errors.
  console.error('[humanjs-mcp] fatal:', error);
  process.exit(1);
});
