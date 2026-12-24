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
import { assertCanWrite, resolveOutputPath, resolveRecordingFormat, writeOutput } from '../output';
import { overwriteArg } from './define';

export function registerRecordingTools(server: McpServer, { sessions, env }: ToolContext): void {
  server.registerTool(
    'human_start_recording',
    {
      title: 'Start recording',
      description:
        'Begins recording the session. Every humanized action until human_stop_recording is captured (frames + action timeline). The visible cursor is in the video. One recording per session at a time. For a natural-looking take: explore the flow first to find correct selectors, then dispatch the whole run — start_recording + every action + stop_recording — in a SINGLE turn (one batch of tool calls), so there are no model-thinking pauses between actions to leave dead air in the video.',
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
        session: z.string().optional().describe('Session ID. Omit for the default session.'),
      },
    },
    async ({ name, video, quality, session }) => {
      await sessions.startRecording(session, { name, video, quality });
      return {
        content: [{ type: 'text', text: `recording started${name ? ` ("${name}")` : ''}` }],
      };
    },
  );

  server.registerTool(
    'human_stop_recording',
    {
      title: 'Stop recording and save',
      description:
        'Stops the active recording and writes it to one or more files in HUMANJS_OUTPUT_DIR. Each filename\'s extension picks its format: .mp4/.webm = video, .gif = animated gif, .json = action timeline, .ts = runnable HumanJS script, .spec.ts/.test.ts = @playwright/test spec (humanized, with derived assertions). Pass several to export the same recording multiple ways, e.g. ["demo.mp4", "checkout.spec.ts"] for a video plus a ready-to-commit test.',
      inputSchema: {
        filenames: z
          .array(z.string())
          .min(1)
          .describe(
            'One or more output filenames. The recording is saved to each, format chosen by extension. e.g. ["demo.mp4"], ["checkout.spec.ts"], or ["demo.mp4", "demo.json", "demo.ts"].',
          ),
        overwrite: overwriteArg,
        session: z.string().optional().describe('Session ID. Omit for the default session.'),
      },
    },
    async ({ filenames, overwrite = false, session }) => {
      // Resolve + validate every path/format BEFORE stopping, so a bad
      // filename doesn't leave the recording stopped-but-unsaved.
      const targets = filenames.map((filename) => {
        const format = resolveRecordingFormat(filename);
        if (format === null) {
          throw new Error(
            `Unsupported output extension for "${filename}". Use .mp4/.webm (video), .gif, .json (timeline), .ts (HumanJS script), or .spec.ts/.test.ts (Playwright test).`,
          );
        }
        return { path: resolveOutputPath(env.outputDir, filename), format };
      });

      for (const { path } of targets) await assertCanWrite(path, overwrite);

      const recording = await sessions.stopRecording(session);
      try {
        const saved: string[] = [];
        for (const { path, format } of targets) {
          // Video/gif read the captured frames; timeline + code export read
          // in-memory events. All are repeatable until dispose().
          await writeOutput(path, overwrite, (staged) => {
            if (format === 'gif') return recording.toGif(staged);
            if (format === 'timeline') return recording.toTimeline(staged);
            if (format === 'humanjs') return recording.toHumanJS(staged);
            if (format === 'playwright') return recording.toPlaywright(staged);
            return recording.toVideo(staged);
          });
          saved.push(path);
        }
        return { content: [{ type: 'text', text: `saved recording to:\n${saved.join('\n')}` }] };
      } finally {
        // Free the captured-frames temp dir now that all exports are done.
        await recording.dispose();
      }
    },
  );
}
