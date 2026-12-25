/**
 * Navigation tools beyond `human_goto`: the browser's own buttons, waiting
 * for a page to get somewhere, and asking where it is.
 *
 * All of them answer with the address the page ended up at. An agent that
 * went "back" needs to know where that is, and there may have been nowhere
 * to go.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Frame, Page } from 'playwright';
import { z } from 'zod';
import type { ToolContext } from '../context';
import { pageContent } from '../page-content';
import { shownUrl } from '../redact';
import { ACTS, READS_PAGE, sessionTools } from './define';

export function registerNavigationTools(server: McpServer, { sessions }: ToolContext): void {
  const tool = sessionTools(server, sessions);

  tool(
    'human_page_info',
    {
      title: 'Page address and title',
      description:
        "Returns the page's current URL and title. The cheapest way to check where you are, e.g. after a click that navigates or a redirect.",
      annotations: READS_PAGE,
      inputSchema: {},
    },
    async ({ human }) => {
      const title = await human.title();
      return pageContent(human.url(), `url: ${shownUrl(human.url())}\ntitle: ${title}`);
    },
  );

  tool(
    'human_reload',
    {
      title: 'Reload the page',
      description: 'Reloads the current page, like the browser’s refresh button.',
      annotations: ACTS,
      inputSchema: {},
    },
    async ({ human }) => {
      await human.reload();
      return `reloaded ${at(human)}`;
    },
  );

  tool(
    'human_goBack',
    {
      title: 'Go back',
      description:
        'Goes back one step in the history of the tab, like the browser’s back button. Says so when there was nothing to go back to.',
      annotations: ACTS,
      inputSchema: {},
    },
    async ({ human, page }) =>
      describeMove('back', page, async () => {
        await human.goBack();
      }),
  );

  tool(
    'human_goForward',
    {
      title: 'Go forward',
      description:
        'Goes forward one step in the history of the tab, undoing a human_goBack. Says so when there was nothing to go forward to.',
      annotations: ACTS,
      inputSchema: {},
    },
    async ({ human, page }) =>
      describeMove('forward', page, async () => {
        await human.goForward();
      }),
  );

  tool(
    'human_waitForURL',
    {
      title: 'Wait for a URL',
      description:
        'Waits until the page is at a URL. Use it after an action that navigates by itself after a while (a login, a checkout), before acting on the next page.',
      annotations: READS_PAGE,
      inputSchema: {
        url: z
          .string()
          .describe(
            'The URL to wait for: exact, or a pattern where * matches within a path segment and ** across them, e.g. "**/dashboard".',
          ),
      },
    },
    async ({ human }, { url }) => {
      try {
        await human.waitForURL(url);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`${message}\nThe page is ${at(human)}.`, { cause: error });
      }
      return `the page is ${at(human)}`;
    },
  );

  tool(
    'human_waitForLoadState',
    {
      title: 'Wait for the page to load',
      description:
        'Waits until the page reaches a load state. Actions already wait for their own target, so this is for reading a page that is still filling in: "networkidle" waits until it has stopped making requests for half a second. A page that never stops (polling, streaming) makes it time out.',
      annotations: READS_PAGE,
      inputSchema: {
        state: z
          .enum(['load', 'domcontentloaded', 'networkidle'])
          .optional()
          .describe('The state to wait for. Defaults to "load".'),
      },
    },
    async ({ human }, { state = 'load' }) => {
      await human.waitForLoadState(state);
      return `reached "${state}" ${at(human)}`;
    },
  );
}

function at(human: { url(): string }): string {
  return `at ${shownUrl(human.url())}`;
}

/** Playwright does nothing, silently, when the history ends there. */
async function describeMove(
  direction: 'back' | 'forward',
  page: Page,
  move: () => Promise<void>,
): Promise<string> {
  let moved = false;
  const notice = (frame: Frame): void => {
    if (frame === page.mainFrame()) moved = true;
  };
  page.on('framenavigated', notice);
  try {
    await move();
  } finally {
    page.off('framenavigated', notice);
  }
  if (!moved) return `there is nothing to go ${direction} to; the page is still ${at(page)}`;
  return `went ${direction}; the page is ${at(page)}`;
}
