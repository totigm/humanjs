/**
 * Browser-lifecycle tools — inspect how the browser is obtained, toggle a
 * persistent profile at runtime, and restart the browser to apply changes.
 *
 * Browser *mode* is otherwise an up-front config decision via env vars
 * (HUMANJS_PERSIST, HUMANJS_USER_DATA_DIR, HUMANJS_MY_BROWSER,
 * HUMANJS_CDP_URL, HUMANJS_CHANNEL). These tools cover the in-chat
 * conveniences; switching to the user's *own* browser stays env-only by
 * design (it's a consent decision the agent shouldn't escalate into).
 * Switching away from it is fine.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ToolContext } from '../context';
import { type BrowserConfig, isMyBrowser } from '../env';
import type { MyBrowserStatus } from '../my-browser';
import { describeExport } from '../recording-export';
import { hostOf } from '../redact';
import type { SessionManager } from '../session-manager';
import { DISCARDS, READS_SERVER, serverTool } from './define';

export function registerBrowserTools(server: McpServer, { sessions, env }: ToolContext): void {
  serverTool(
    server,
    'human_browser_info',
    {
      title: 'Browser configuration',
      description:
        "Reports which browser this server works in (a fresh one, one with a saved profile, or a window in the user's own browser), whether it is running or connected, and whether logins persist. Use it to explain to the user why they are or are not signed in, and how to change it.",
      annotations: READS_SERVER,
      inputSchema: {},
    },
    async () => {
      const { running, configured, channel, pendingRestart, mine } = sessions.browserInfo();
      const current = running ?? configured;
      const lines = describeBrowser(current, mine);
      if (isMyBrowser(current)) {
        lines.push(describeConnection(mine));
      } else {
        lines.push(`Channel: ${channel ?? 'bundled Chromium'}.`);
        lines.push(`Browser running: ${running ? 'yes' : 'no'}.`);
      }
      if (pendingRestart) {
        lines.push(
          `Not applied yet: ${describeBrowser(configured)[0]} Call human_restart_browser to apply it now.`,
        );
      }
      return lines.join('\n');
    },
  );

  serverTool(
    server,
    'human_enable_persistence',
    {
      title: 'Enable a persistent profile',
      description:
        "Switches HumanJS to a persistent browser profile so logins/cookies survive across runs. Takes effect on the next browser start; pass restartNow:true to apply immediately (restarting discards the current page — re-navigate after). For a permanent default, set HUMANJS_PERSIST=true in the MCP config instead. Note: the profile is a separate one and starts signed out. The user's own browser, with their logins, is a setting that only they can turn on (HUMANJS_MY_BROWSER).",
      annotations: DISCARDS,
      inputSchema: {
        profile: z
          .string()
          .optional()
          .describe(
            'Optional profile name, to keep separate logins apart, e.g. "work". A name, not a path. Omit for the default profile.',
          ),
        restartNow: z
          .boolean()
          .optional()
          .describe(
            'Restart the browser immediately to apply (discards the current page). Default false.',
          ),
      },
    },
    async ({ profile, restartNow }) => {
      sessions.enablePersistence(profile);
      const { running, configured, pendingRestart } = sessions.browserInfo();
      const lines = [`Persistence enabled. ${describeBrowser(configured)[0]}`];
      if (!running) lines.push('It will apply on the next action.');
      else if (!pendingRestart) lines.push('The running browser already uses it.');
      else if (restartNow) lines.push(...(await restart(sessions)));
      else {
        lines.push(
          'Active on the next browser start. Call human_restart_browser to apply now (discards the current page).',
        );
      }
      // The user's own browser comes before a saved profile when both are set.
      const { mode } = env.browser;
      const mine = { mine: 'HUMANJS_MY_BROWSER', cdp: 'HUMANJS_CDP_URL' };
      const instead = mode === 'mine' || mode === 'cdp' ? ` and remove ${mine[mode]}` : '';
      const setting =
        profile === undefined || configured.mode !== 'persistent'
          ? 'HUMANJS_PERSIST=true'
          : `HUMANJS_USER_DATA_DIR=${configured.userDataDir}`;
      lines.push(`For a permanent default, set ${setting}${instead} in the MCP config.`);
      return lines.join('\n');
    },
  );

  serverTool(
    server,
    'human_restart_browser',
    {
      title: 'Restart the browser',
      description:
        "Closes the browser and all sessions; the next action launches a fresh one in the configured mode. Use to apply a persistence change, or to recover a wedged browser: it takes effect at once and cuts off every action that is still running or queued, so do not send it in the same turn as the actions before it. Discards open pages/tabs — re-navigate afterward. A recording that is still open is stopped and saved. The user's own browser stays open: only the window of HumanJS is closed, and the next action may need the user to allow the connection again.",
      annotations: DISCARDS,
      inputSchema: {},
    },
    async () => (await restart(sessions)).join('\n'),
  );
}

/** Closes everything, and says so along with any recording that was cut short. */
async function restart(sessions: SessionManager): Promise<string[]> {
  const { running, configured } = sessions.browserInfo();
  const recordings = await sessions.closeAll();
  let closed = 'Browser closed.';
  if (running && isMyBrowser(running)) {
    closed =
      'Disconnected from your browser, which stays open. The window of HumanJS in it is closed.';
  } else if (!running && isMyBrowser(configured)) {
    closed = 'No window was open in your browser.';
  }
  const next = isMyBrowser(configured)
    ? 'The next action connects to it again, and it may ask you for permission'
    : 'The next action launches a fresh browser in the configured mode';
  return [
    `${closed} ${next} — re-navigate to your page.`,
    ...recordings.map((report) => `A recording was open. ${describeExport(report)}`),
  ];
}

/** What a browser configuration means for the user. The first line sums it up. */
function describeBrowser(config: BrowserConfig, mine?: MyBrowserStatus | null): string[] {
  const inYours =
    'What is done there is done with your accounts. Your own tabs are not read, changed or closed.';
  switch (config.mode) {
    case 'mine': {
      const name = mine?.name ?? config.browser;
      return [
        `Mode: a window in your own browser${name ? ` (${name})` : ''}, with your logins.`,
        inYours,
      ];
    }
    case 'cdp':
      return [
        `Mode: a window in the browser you started (${hostOf(config.cdpUrl)}), with its logins.`,
        inYours,
      ];
    case 'persistent':
      return [
        `Mode: persistent profile at ${config.userDataDir}.`,
        'Logins persist across runs (sign in once; it sticks).',
      ];
    case 'ephemeral':
      return [
        'Mode: ephemeral — a fresh, empty profile each run (no saved logins).',
        'To keep logins across runs: call human_enable_persistence, or set HUMANJS_PERSIST=true in the MCP config for a permanent default.',
      ];
  }
}

/** How far we got with the browser of the user, and what is missing. */
function describeConnection(mine: MyBrowserStatus | null): string {
  if (mine?.name) return 'Connected: yes.';
  if (mine?.waitingFor) return `Connected: not yet.\n${mine.waitingFor}`;
  return 'Connected: no. The next action connects, and the browser may ask you for permission.';
}
