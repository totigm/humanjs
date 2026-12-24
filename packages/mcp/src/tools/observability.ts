/**
 * Observability tools — what the page said about itself.
 *
 * Screenshots and page text show what rendered; they say nothing about a
 * CORS rejection, a 404 on an asset, or an uncaught TypeError that left a
 * component half-mounted. These two tools close that gap, which otherwise
 * pushes an agent into guessing or into checking with `curl` from outside
 * the browser — where the request has none of the browser's origin,
 * cookies, or headers, so the failure being investigated does not even
 * reproduce.
 *
 * Buffers start filling when the session is created, so an agent can act
 * first and ask afterwards; there is no "start capturing" call to forget.
 *
 * Both are announced as read-only although `clear` empties a buffer: it is
 * this server's own notebook, nothing on the page or the disk changes.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ToolContext } from '../context';
import { formatConsole, formatNetwork, queryConsole, queryNetwork } from '../observability';
import { READS_PAGE, sessionTools } from './define';

const patternArg = z
  .string()
  .optional()
  .describe(
    'Case-insensitive regular expression to filter by. Omit to see everything. Use it to cut noise on chatty pages, e.g. "cors|refused" or "\\\\.png$".',
  );

/** Keeps a single response token-bounded on pages that log or fetch constantly. */
const DEFAULT_LIMIT = 50;

const limitArg = z
  .number()
  .int()
  .positive()
  .optional()
  .describe(
    `Maximum entries to return, most recent first-in-list-last (default ${DEFAULT_LIMIT}). The count of everything that matched is always reported, so you can tell when you are seeing a slice.`,
  );

const offsetArg = z
  .number()
  .int()
  .min(0)
  .optional()
  .describe(
    'Skip this many of the most recent matches, to page back through older ones. An answer that left some out says which offset comes next.',
  );

const clearArg = z
  .boolean()
  .optional()
  .describe(
    'Empty the WHOLE buffer after this read — not only the entries returned, and not only the ones that matched your filter. Use it for a clean slate before an action, so the next call shows just what that action caused. How many entries it discarded is reported back.',
  );

/**
 * Appends what a `clear` actually threw away.
 *
 * `clear` empties the buffer, not the slice that was returned, so a
 * filtered read can discard evidence the agent never saw. Saying how much
 * went is the difference between a clean slate and a silent loss.
 */
function withClearNote(text: string, discarded: number): string {
  if (discarded === 0) return `${text}\n— buffer was already empty`;
  return `${text}\n— buffer cleared, ${discarded} entr${discarded === 1 ? 'y' : 'ies'} discarded`;
}

export function registerObservabilityTools(server: McpServer, { sessions }: ToolContext): void {
  const tool = sessionTools(server, sessions);

  tool(
    'human_console_messages',
    {
      title: 'Read the browser console',
      description:
        "Returns console output and uncaught page errors captured for this session, newest last. Capture starts when the session is created, so this covers everything since — including errors thrown during the first page load. The go-to tool when something looks wrong on the page but the screenshot doesn't explain why: CORS rejections, failed asset loads, and thrown exceptions all surface here and nowhere else.",
      annotations: READS_PAGE,
      inputSchema: {
        pattern: patternArg,
        onlyErrors: z
          .boolean()
          .optional()
          .describe(
            'Keep only console.error output and uncaught page errors, dropping log/info/warn/debug.',
          ),
        limit: limitArg,
        offset: offsetArg,
        clear: clearArg,
      },
    },
    async ({ observers, page }, { pattern, onlyErrors, limit, offset, clear }) => {
      const result = queryConsole(observers.console, {
        pattern,
        onlyErrors,
        limit: limit ?? DEFAULT_LIMIT,
        offset,
      });
      const formatted = formatConsole(result, page.url());
      const discarded = observers.console.size;
      if (clear) observers.console.clear();
      return clear ? withClearNote(formatted, discarded) : formatted;
    },
  );

  tool(
    'human_network_requests',
    {
      title: 'Inspect network activity',
      description:
        'Returns network responses captured for this session, newest last, with method, URL, HTTP status and round-trip time. The values of URL parameters that look like credentials are masked. Requests that never got a response (DNS failure, blocked by CORS, aborted) are included with the browser\'s failure reason instead of a status. Use `onlyFailures` to answer "what broke?" in one call — it covers both 4xx/5xx responses and requests that never completed.',
      annotations: READS_PAGE,
      inputSchema: {
        pattern: patternArg,
        onlyFailures: z
          .boolean()
          .optional()
          .describe(
            'Keep only 4xx/5xx responses and requests that failed before responding. The fastest way to find a broken asset or API call.',
          ),
        status: z
          .number()
          .int()
          .optional()
          .describe('Keep only responses with this exact HTTP status, e.g. 404 or 500.'),
        limit: limitArg,
        offset: offsetArg,
        clear: clearArg,
      },
    },
    async ({ observers, page }, { pattern, onlyFailures, status, limit, offset, clear }) => {
      const result = queryNetwork(observers.network, {
        pattern,
        onlyFailures,
        status,
        limit: limit ?? DEFAULT_LIMIT,
        offset,
      });
      const formatted = formatNetwork(result, page.url());
      const discarded = observers.network.size;
      if (clear) observers.network.clear();
      return clear ? withClearNote(formatted, discarded) : formatted;
    },
  );
}
