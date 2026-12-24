/**
 * How every tool is registered.
 *
 * A tool states its schema and what it does; what all of them share lives
 * here: the `session` argument, running on the right session in the right
 * order, and passing on what the session noticed along the way.
 */

import type { McpServer, ToolCallback } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Session } from '../session';
import type { Outcome, SessionManager } from '../session-manager';

/** What a tool answers: a line of text, or content blocks. */
export type Reply = string | CallToolResult['content'];

export interface ToolConfig<Shape extends z.ZodRawShape> {
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Shape;
}

type Args<Shape extends z.ZodRawShape> = z.output<z.ZodObject<Shape>>;

export const sessionArg = z
  .string()
  .optional()
  .describe(
    'Session ID to act on. Omit to use the default session (created lazily on first call). Use human_create_session for parallel browsers.',
  );

/** Shared by the tools that write a file. */
export const overwriteArg = z
  .boolean()
  .optional()
  .describe(
    'Replace the file if one with that name exists. Default false: the call fails instead, and nothing is lost.',
  );

/**
 * A tool about the server itself (its sessions, its browser). It answers
 * right away, whatever the sessions are doing.
 */
export function serverTool<Shape extends z.ZodRawShape>(
  server: McpServer,
  name: string,
  config: ToolConfig<Shape>,
  handler: (args: Args<Shape>) => Promise<Reply | Outcome<Reply>>,
): void {
  const callback = async (args: Args<Shape>): Promise<CallToolResult> => {
    const reply = await handler(args);
    return typeof reply === 'object' && 'notes' in reply
      ? toResult(reply.value, reply.notes)
      : toResult(reply);
  };
  // The SDK derives the callback's type from the shape through conditional
  // types that TypeScript cannot resolve while `Shape` is still generic.
  server.registerTool(name, config, callback as unknown as ToolCallback<Shape>);
}

/**
 * Registers tools that act on a session. Such a tool takes its place in the
 * session's queue, and its answer carries the session's notes.
 */
export function sessionTools(server: McpServer, sessions: SessionManager) {
  return <Shape extends z.ZodRawShape>(
    name: string,
    config: ToolConfig<Shape>,
    handler: (session: Session, args: Args<Shape>) => Promise<Reply>,
  ): void => {
    const inputSchema = { ...config.inputSchema, session: sessionArg };
    serverTool(server, name, { ...config, inputSchema }, (args) => {
      const { session: id, ...own } = args as { session?: string };
      return sessions.run(id, (session) => handler(session, own as Args<Shape>));
    });
  };
}

/** Notes go on lines of their own after the answer. */
function toResult(reply: Reply, notes: readonly string[] = []): CallToolResult {
  if (typeof reply === 'string') {
    return { content: [{ type: 'text', text: [reply, ...notes].join('\n') }] };
  }
  if (notes.length === 0) return { content: reply };
  return { content: [...reply, { type: 'text', text: notes.join('\n') }] };
}
