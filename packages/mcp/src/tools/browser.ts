/**
 * Browser-lifecycle tools — inspect how the browser is obtained, toggle a
 * persistent profile at runtime, and restart the browser to apply changes.
 *
 * Browser *mode* (ephemeral / persistent / CDP-attach) is otherwise an
 * up-front config decision via env vars (HUMANJS_PERSIST,
 * HUMANJS_USER_DATA_DIR, HUMANJS_CDP_URL, HUMANJS_CHANNEL). These tools
 * cover the in-chat conveniences; switching to the user's *real* browser
 * stays env-only by design (it's a consent decision the agent shouldn't
 * escalate into).
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ToolContext } from '../context';
import type { BrowserConfig } from '../env';
import { describeExport } from '../recording-export';
import { hostOf } from '../redact';
import type { SessionManager } from '../session-manager';
import { DISCARDS, READS_SERVER, serverTool } from './define';

export function registerBrowserTools(server: McpServer, { sessions }: ToolContext): void {
  serverTool(
    server,
    'human_browser_info',
    {
      title: 'Browser configuration',
      description:
        'Reports how the browser is obtained (ephemeral fresh profile, persistent profile, or attached over CDP), the channel, and whether logins persist. Use it to explain to the user why they are or are not signed in, and how to change it.',
      annotations: READS_SERVER,
      inputSchema: {},
    },
    async () => {
      const { running, configured, channel, pendingRestart } = sessions.browserInfo();
      const lines = describeBrowser(running ?? configured);
      lines.push(`Channel: ${channel ?? 'bundled Chromium'}.`);
      lines.push(`Browser running: ${running ? 'yes' : 'no'}.`);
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
        'Switches HumanJS to a persistent browser profile so logins/cookies survive across runs. Takes effect on the next browser start; pass restartNow:true to apply immediately (restarting discards the current page — re-navigate after). For a permanent default, set HUMANJS_PERSIST=true in the MCP config instead. Note: this does NOT use your real Chrome profile (that stays an env-only, opt-in setting).',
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
      const setting =
        profile === undefined || configured.mode !== 'persistent'
          ? 'HUMANJS_PERSIST=true'
          : `HUMANJS_USER_DATA_DIR=${configured.userDataDir}`;
      lines.push(`For a permanent default, set ${setting} in the MCP config.`);
      return lines.join('\n');
    },
  );

  serverTool(
    server,
    'human_restart_browser',
    {
      title: 'Restart the browser',
      description:
        'Closes the browser and all sessions; the next action launches a fresh one in the configured mode. Use to apply a persistence change, or to recover a wedged browser: it takes effect at once and cuts off every action that is still running or queued, so do not send it in the same turn as the actions before it. Discards open pages/tabs — re-navigate afterward. A recording that is still open is stopped and saved. (Does not affect a CDP-attached browser beyond disconnecting.)',
      annotations: DISCARDS,
      inputSchema: {},
    },
    async () => (await restart(sessions)).join('\n'),
  );
}

/** Closes everything, and says so along with any recording that was cut short. */
async function restart(sessions: SessionManager): Promise<string[]> {
  const recordings = await sessions.closeAll();
  return [
    'Browser closed. The next action launches a fresh one in the configured mode — re-navigate to your page.',
    ...recordings.map((report) => `A recording was open. ${describeExport(report)}`),
  ];
}

/** What a browser configuration means for the user. The first line sums it up. */
function describeBrowser(config: BrowserConfig): string[] {
  switch (config.mode) {
    case 'cdp':
      return [
        `Mode: attached to your running browser over CDP (${hostOf(config.cdpUrl)}).`,
        "Uses that browser's existing logins, tabs, and extensions.",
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
