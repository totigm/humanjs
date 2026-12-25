/**
 * How every tool is registered.
 *
 * A tool states its schema and what it does; what all of them share lives
 * here: the `session` argument, running on the right session in the right
 * order, and passing on what the session noticed along the way.
 */

import { stripVTControlCharacters } from 'node:util';
import type { McpServer, ToolCallback } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { redactInputs, redactUrls } from '../redact';
import type { Session } from '../session';
import type { Outcome, SessionManager } from '../session-manager';

/** What a tool answers: text, or content blocks. */
export type Reply = string | CallToolResult['content'];

export interface ToolConfig<Shape extends z.ZodRawShape> {
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Shape;
  /** One of the kinds below. A client may use it to decide what to confirm. */
  readonly annotations: ToolAnnotations;
}

/** Looks at the page and changes nothing. */
export const READS_PAGE = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

/** Moves the cursor or the view. The page may react, but nothing is submitted. */
export const MOVES = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

/**
 * Does something on the page. What a click does is up to the page, so all
 * of these count as able to destroy something.
 */
export const ACTS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
} as const;

/** Reports on this server. */
export const READS_SERVER = { ...READS_PAGE, openWorldHint: false } as const;

/** Changes how this server behaves from now on. */
export const CONFIGURES = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** Starts something in this server that did not exist before. */
export const CREATES = { ...CONFIGURES, idempotentHint: false } as const;

/** Throws away an open page and what it holds. */
export const DISCARDS = { ...CONFIGURES, destructiveHint: true } as const;

/** Writes to the output folder, and can replace a file there if told to. */
export const WRITES_FILE = { ...CREATES, destructiveHint: true } as const;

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
    try {
      const reply = await handler(args);
      return typeof reply === 'object' && 'notes' in reply
        ? toResult(reply.value, reply.notes)
        : toResult(reply);
    } catch (error) {
      throw presentable(error);
    }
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

const ERROR_LIMIT = 4000;

/**
 * An error as the agent should read it. Playwright writes its errors for a
 * terminal, with color codes, and quotes the addresses and the elements it
 * was working with.
 */
function presentable(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  const text = redactUrls(redactInputs(stripVTControlCharacters(message))).trimEnd();
  if (text.length <= ERROR_LIMIT) return new Error(text);
  return new Error(`${text.slice(0, ERROR_LIMIT)}… (${text.length - ERROR_LIMIT} more characters)`);
}
