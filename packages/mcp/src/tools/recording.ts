/**
 * Recording tools — capture a humanized session to video / gif / timeline.
 *
 * `human.record()` is callback-based, so these reshape it into start/stop:
 * `human_start_recording` opens capture, every humanized action in between
 * is recorded, `human_stop_recording` finalizes and writes the file. The
 * stop-signal plumbing lives in SessionManager; these tools just drive it
 * and pick the output format from the filename extension.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ToolContext } from '../context';
import { resolveOutputPath, resolveRecordingFormat } from '../output';
import { describeExport } from '../recording-export';
import { CREATES, overwriteArg, serverTool, sessionArg, sessionTools, WRITES_FILE } from './define';

export function registerRecordingTools(server: McpServer, { sessions, env }: ToolContext): void {
  const tool = sessionTools(server, sessions);

  tool(
    'human_start_recording',
    {
      title: 'Start recording',
      description:
        'Begins recording the session. Every humanized action until human_stop_recording is captured (frames + action timeline). The visible cursor is in the video. One recording per session at a time. For a natural-looking take: explore the flow first to find correct selectors, then dispatch the whole run — start_recording + every action + stop_recording — in a SINGLE turn (one batch of tool calls), so there are no model-thinking pauses between actions to leave dead air in the video.',
      annotations: CREATES,
      inputSchema: {
        name: z
          .string()
          .optional()
          .describe('Label for the recording (used in the timeline + the fallback filename).'),
        video: z
          .boolean()
          .optional()
          .describe('Capture video frames. Default true. Set false for a timeline-only recording.'),
        quality: z
          .enum(['fast', 'standard', 'high', 'lossless'])
          .optional()
          .describe('Capture/encode quality. Default "high" (1080p, visually lossless).'),
      },
    },
    async (session, { name, video, quality }) => {
      await session.startRecording({ name, video, quality });
      return `recording started${name ? ` ("${name}")` : ''}`;
    },
  );

  serverTool(
    server,
    'human_stop_recording',
    {
      title: 'Stop recording and save',
      description:
        'Stops the active recording and writes it to one or more files in HUMANJS_OUTPUT_DIR. Each filename\'s extension picks its format: .mp4/.webm = video, .gif = animated gif, .json = action timeline, .ts = runnable HumanJS script, .spec.ts/.test.ts = @playwright/test spec (humanized, with derived assertions). Pass several to export the same recording multiple ways, e.g. ["demo.mp4", "checkout.spec.ts"] for a video plus a ready-to-commit test. Each file is written on its own, so one that fails does not affect the others; if none can be written, the action timeline is kept as .json.',
      annotations: WRITES_FILE,
      inputSchema: {
        filenames: z
          .array(z.string())
          .min(1)
          .describe(
            'One or more output filenames. The recording is saved to each, format chosen by extension. e.g. ["demo.mp4"], ["checkout.spec.ts"], or ["demo.mp4", "demo.json", "demo.ts"].',
          ),
        overwrite: overwriteArg,
        session: sessionArg,
      },
    },
    async ({ filenames, overwrite = false, session }) => {
      // Checked BEFORE stopping: a take cannot be redone for free, so a bad
      // filename must leave it running. `stopRecording` does the same with
      // what depends on the recording and the disk.
      const targets = filenames.map((filename) => {
        const format = resolveRecordingFormat(filename);
        if (format === null) {
          throw new Error(
            `Unsupported output extension for "${filename}". Use .mp4/.webm (video), .gif, .json (timeline), .ts (HumanJS script), or .spec.ts/.test.ts (Playwright test).`,
          );
        }
        return { path: resolveOutputPath(env.outputDir, filename), format };
      });

      const report = await sessions.stopRecording(session, targets, overwrite);
      const text = describeExport(report);
      if (report.saved.length === 0) throw new Error(text);
      return text;
    },
  );
}
