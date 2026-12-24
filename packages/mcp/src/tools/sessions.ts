/**
 * Session tools — multi-session control. Most agents never touch these:
 * the default session is created lazily and every other tool defaults to
 * it. They exist for the parallel-browser case (e.g. comparing two flows
 * side by side, or isolating cookies between accounts).
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ToolContext } from '../context';
import { describeExport } from '../recording-export';
import { CREATES, DISCARDS, READS_SERVER, serverTool } from './define';

const personalityArg = z
  .enum(['careful', 'fast', 'distracted', 'precise'])
  .optional()
  .describe('Personality preset for this session. Defaults to HUMANJS_PERSONALITY.');

const speedArg = z
  .enum(['human', 'fast', 'instant'])
  .optional()
  .describe(
    'Humanization pace. "human" (default) = full realistic motion; "fast" = humanized but quick; "instant" = no humanized motion. Defaults to HUMANJS_SPEED.',
  );

export function registerSessionTools(server: McpServer, { sessions }: ToolContext): void {
  serverTool(
    server,
    'human_create_session',
    {
      title: 'Create a browser session',
      description:
        'Opens a new isolated session (its own browser context, cookies, viewport) under the given ID. Only needed for parallel browsers — for a single browser, just omit the session arg on other tools and the default session is used.',
      annotations: CREATES,
      inputSchema: {
        id: z.string().describe('Unique session ID, e.g. "buyer", "seller".'),
        personality: personalityArg,
        speed: speedArg,
        seed: z
          .union([z.string(), z.number()])
          .optional()
          .describe(
            'Makes the humanized motion and timing repeatable: the same seed and the same actions give the same cursor paths and typing rhythm. Use it for recordings you want to reproduce.',
          ),
        width: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Viewport width in CSS px. Defaults to HUMANJS_VIEWPORT. Requires height. Does not apply in the user's own browser, where a window keeps its size.",
          ),
        height: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Viewport height in CSS px. Requires width.'),
      },
    },
    async ({ id, personality, speed, seed, width, height }) => {
      if ((width === undefined) !== (height === undefined)) {
        throw new Error('Provide both width and height, or neither.');
      }
      const viewport = width !== undefined && height !== undefined ? { width, height } : undefined;
      const { value: session, notes } = await sessions.create(id, {
        personality,
        speed,
        seed,
        viewport,
      });
      return {
        value: `created session "${session.id}" (personality: ${session.personality}, speed: ${session.speed})`,
        notes,
      };
    },
  );

  serverTool(
    server,
    'human_close_session',
    {
      title: 'Close a browser session',
      description:
        'Closes a session and frees its browser context. Sent in the same turn as other calls on that session, it runs after them. Sent later, it takes effect at once and cuts off whatever is still running or queued, so it also gets rid of a stuck action. A recording that is still open is stopped and saved. Closing the default session is allowed — it will be recreated lazily on the next call.',
      annotations: DISCARDS,
      inputSchema: {
        id: z.string().describe('Session ID to close.'),
      },
    },
    async ({ id }) => {
      const closed = await sessions.close(id);
      if (closed === null) return `there is no open session "${id}"`;
      const lines = [`closed session "${id}"`];
      if (closed.recording) lines.push(describeExport(closed.recording));
      if (!closed.released) {
        lines.push(
          'note: the browser is not responding, so its page may still be open. Call human_restart_browser before going on.',
        );
      }
      return lines.join('\n');
    },
  );

  serverTool(
    server,
    'human_list_sessions',
    {
      title: 'List open sessions',
      description:
        'Lists every currently-open session with its personality. Use to orient before acting on a specific session.',
      annotations: READS_SERVER,
      inputSchema: {},
    },
    async () => {
      const list = sessions.list();
      return list.length === 0
        ? 'no open sessions (the default session is created on first action)'
        : list.map((s) => `${s.id} (personality: ${s.personality}, speed: ${s.speed})`).join('\n');
    },
  );
}
