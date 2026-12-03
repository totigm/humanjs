/**
 * Primitive tools — the humanized actions a user / AI agent performs in
 * the browser. Each wraps a single `human.*` method, exposes a focused Zod
 * schema, and returns a short text confirmation so the agent has something
 * to reason about.
 *
 * Mouse targets (click, rightClick, move, drag endpoints) accept a selector
 * OR raw x/y coordinates — see `targets.ts`. Coordinates are the fallback
 * for controls with no clean selector (icon-only buttons, canvas, SVG)
 * that the AI can see in a screenshot.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ToolContext } from '../context';
import { resolveUploadPath } from '../output';
import { withNotes } from '../session';
import { resolveTarget, targetFields } from './targets';

const sessionArg = z
  .string()
  .optional()
  .describe(
    'Session ID to act on. Omit to use the default session (created lazily on first call). Use human_create_session for parallel browsers.',
  );

export function registerPrimitiveTools(server: McpServer, { sessions, env }: ToolContext): void {
  server.registerTool(
    'human_goto',
    {
      title: 'Navigate to URL',
      description:
        'Navigates the session\'s page to a URL. Plugins observe a "goto" action. Equivalent to a user typing a URL in the address bar.',
      inputSchema: {
        url: z.string().url().describe('Absolute URL to navigate to.'),
        session: sessionArg,
      },
    },
    async ({ url, session }) => {
      const { human } = await sessions.get(session);
      await human.goto(url);
      return { content: [{ type: 'text', text: `navigated to ${url}` }] };
    },
  );

  server.registerTool(
    'human_click',
    {
      title: 'Click (humanized)',
      description:
        'Moves the cursor to the target along a humanized Bezier path and clicks. Target is a selector OR x/y coordinates — use coordinates for icon-only buttons or anything with no clean selector that you can see in a screenshot.',
      inputSchema: { ...targetFields, session: sessionArg },
    },
    async ({ selector, x, y, session }) => {
      const active = await sessions.get(session);
      const target = resolveTarget({ selector, x, y });
      const notes = await withNotes(active, () => active.human.click(target));
      return reply(`clicked ${describeTarget(selector, x, y)}`, notes);
    },
  );

  server.registerTool(
    'human_rightClick',
    {
      title: 'Right-click (humanized)',
      description:
        'Right-clicks the target to open a context menu. Same motion as human_click; only the dispatched button differs. Target is a selector OR x/y coordinates.',
      inputSchema: { ...targetFields, session: sessionArg },
    },
    async ({ selector, x, y, session }) => {
      const active = await sessions.get(session);
      const target = resolveTarget({ selector, x, y });
      const notes = await withNotes(active, () => active.human.rightClick(target));
      return reply(`right-clicked ${describeTarget(selector, x, y)}`, notes);
    },
  );

  server.registerTool(
    'human_doubleClick',
    {
      title: 'Double-click (humanized)',
      description:
        'Double-clicks the target — same humanized motion as human_click, but two presses within the OS double-click window. Use for things that open/activate on double-click (list rows, file items, editable cells). Target is a selector OR x/y coordinates.',
      inputSchema: { ...targetFields, session: sessionArg },
    },
    async ({ selector, x, y, session }) => {
      const active = await sessions.get(session);
      const target = resolveTarget({ selector, x, y });
      const notes = await withNotes(active, () => active.human.doubleClick(target));
      return reply(`double-clicked ${describeTarget(selector, x, y)}`, notes);
    },
  );

  server.registerTool(
    'human_hover',
    {
      title: 'Hover an element (humanized)',
      description:
        'Moves the cursor to an element and settles on it (no click), letting hover-triggered UI fire — tooltips, dropdowns. Element-bound only; for positioning the cursor at coordinates without an element, use human_move.',
      inputSchema: {
        selector: z.string().describe('Selector of the element to hover.'),
        session: sessionArg,
      },
    },
    async ({ selector, session }) => {
      const active = await sessions.get(session);
      const notes = await withNotes(active, () => active.human.hover(selector));
      return reply(`hovered ${selector}`, notes);
    },
  );

  server.registerTool(
    'human_move',
    {
      title: 'Move the cursor (humanized)',
      description:
        'Moves the cursor to a target along a Bezier path with no click and no settle dwell — pure positioning. Useful before a keyboard action, for canvas work, or cinematic beats. Target is a selector OR x/y coordinates.',
      inputSchema: { ...targetFields, session: sessionArg },
    },
    async ({ selector, x, y, session }) => {
      const active = await sessions.get(session);
      const target = resolveTarget({ selector, x, y });
      const notes = await withNotes(active, () => active.human.move(target));
      return reply(`moved to ${describeTarget(selector, x, y)}`, notes);
    },
  );

  server.registerTool(
    'human_drag',
    {
      title: 'Drag (humanized)',
      description:
        'Drags from one location to another — cursor → source, mousedown, source → destination, mouseup, all humanized. Each endpoint is a selector OR x/y coordinates (use coordinates for sliders, canvas, SVG handles).',
      inputSchema: {
        fromSelector: z
          .string()
          .optional()
          .describe('Source selector. Provide this OR fromX/fromY.'),
        fromX: z.number().optional().describe('Source X coordinate. Requires fromY.'),
        fromY: z.number().optional().describe('Source Y coordinate. Requires fromX.'),
        toSelector: z
          .string()
          .optional()
          .describe('Destination selector. Provide this OR toX/toY.'),
        toX: z.number().optional().describe('Destination X coordinate. Requires toY.'),
        toY: z.number().optional().describe('Destination Y coordinate. Requires toX.'),
        session: sessionArg,
      },
    },
    async ({ fromSelector, fromX, fromY, toSelector, toX, toY, session }) => {
      const active = await sessions.get(session);
      const from = resolveTarget({ selector: fromSelector, x: fromX, y: fromY });
      const to = resolveTarget({ selector: toSelector, x: toX, y: toY });
      const notes = await withNotes(active, () => active.human.drag(from, to));
      return reply(
        `dragged ${describeTarget(fromSelector, fromX, fromY)} → ${describeTarget(toSelector, toX, toY)}`,
        notes,
      );
    },
  );

  server.registerTool(
    'human_type',
    {
      title: 'Type text (humanized)',
      description:
        'Clicks the element to focus it, then types with humanized per-key rhythm. The current personality controls speed, typo probability, and corrections (HUMANJS_PERSONALITY / human_set_personality). If this types into a search/filter, the results re-render (often debounced) — use a specific selector for the result, as the list shifts as it filters.',
      inputSchema: {
        selector: z.string().describe('Selector of the input/textarea/contenteditable.'),
        value: z.string().describe('Text to type. May contain newlines.'),
        session: sessionArg,
      },
    },
    async ({ selector, value, session }) => {
      const active = await sessions.get(session);
      const notes = await withNotes(active, () => active.human.type(selector, value));
      return reply(`typed ${value.length} chars into ${selector}`, notes);
    },
  );

  server.registerTool(
    'human_paste',
    {
      title: 'Paste text (one shot)',
      description:
        'Inserts text in one shot (the Cmd-V semantic) — focuses the field, then sets the whole value via insertText with no per-key timing. Use for long strings where humanized typing would be slow. Does not fire the page paste event.',
      inputSchema: {
        selector: z.string().describe('Selector of the field to paste into.'),
        value: z.string().describe('Text to insert.'),
        session: sessionArg,
      },
    },
    async ({ selector, value, session }) => {
      const active = await sessions.get(session);
      const notes = await withNotes(active, () => active.human.paste(selector, value));
      return reply(`pasted ${value.length} chars into ${selector}`, notes);
    },
  );

  server.registerTool(
    'human_clear',
    {
      title: 'Clear a field (humanized)',
      description:
        'Clears a text field (input/textarea/contenteditable) with a real keyboard gesture — click to focus, select-all, then delete — firing the input events the page expects. Use before human_type when you need to replace an existing value rather than append to it.',
      inputSchema: {
        selector: z.string().describe('Selector of the field to clear.'),
        session: sessionArg,
      },
    },
    async ({ selector, session }) => {
      const active = await sessions.get(session);
      const notes = await withNotes(active, () => active.human.clear(selector));
      return reply(`cleared ${selector}`, notes);
    },
  );

  server.registerTool(
    'human_selectText',
    {
      title: 'Select an element’s text (humanized)',
      description:
        'Selects (highlights) text inside an element — moves the cursor to it, then selects. By default selects all of the element’s text; pass `text` to select just that substring (found inside the element, whitespace-tolerant, first match; falls back to the whole element if not found). Use before copying, replacing, or triggering a highlight menu.',
      inputSchema: {
        selector: z.string().describe('Selector of the element whose text to select.'),
        text: z
          .string()
          .optional()
          .describe('Optional substring to select instead of the element’s whole text.'),
        session: sessionArg,
      },
    },
    async ({ selector, text, session }) => {
      const active = await sessions.get(session);
      const notes = await withNotes(active, () =>
        active.human.selectText(selector, text === undefined ? undefined : { text }),
      );
      const what = text === undefined ? 'text' : `"${text}"`;
      return reply(`selected ${what} in ${selector}`, notes);
    },
  );

  server.registerTool(
    'human_check',
    {
      title: 'Check a box (humanized)',
      description:
        'Ticks a checkbox or radio — moves the cursor to it and clicks, but only if it is not already checked (a real user does not re-click a ticked box). Verifies the resulting state. Pass the checkbox/radio input itself (or a [role=checkbox]) — not a wrapping <label> — so the current state can be read and the click stays idempotent.',
      inputSchema: {
        selector: z.string().describe('Selector of the checkbox/radio input.'),
        session: sessionArg,
      },
    },
    async ({ selector, session }) => {
      const active = await sessions.get(session);
      const notes = await withNotes(active, () => active.human.check(selector));
      return reply(`checked ${selector}`, notes);
    },
  );

  server.registerTool(
    'human_uncheck',
    {
      title: 'Uncheck a box (humanized)',
      description:
        'Unticks a checkbox — humanized click only if currently checked. Radios cannot be unchecked by clicking (select a different option instead). Pass the checkbox input itself (or a [role=checkbox]) — not a wrapping <label> — so its state can be read and the click stays idempotent.',
      inputSchema: {
        selector: z.string().describe('Selector of the checkbox input.'),
        session: sessionArg,
      },
    },
    async ({ selector, session }) => {
      const active = await sessions.get(session);
      const notes = await withNotes(active, () => active.human.uncheck(selector));
      return reply(`unchecked ${selector}`, notes);
    },
  );

  server.registerTool(
    'human_selectOption',
    {
      title: 'Select dropdown option (humanized)',
      description:
        "Chooses option(s) in a native <select> — moves the cursor to the dropdown, then sets the value (native selects open an OS menu automation can't drive, so the value is set programmatically, firing change/input). For custom DOM dropdowns, use human_click on the rendered options instead. Match by value(s); pass one string or an array for multi-selects.",
      inputSchema: {
        selector: z.string().describe('Selector of the <select> element.'),
        values: z
          .union([z.string(), z.array(z.string())])
          .describe('Option value, or array of values for a multi-select.'),
        session: sessionArg,
      },
    },
    async ({ selector, values, session }) => {
      const { human } = await sessions.get(session);
      const selected = await human.selectOption(selector, values);
      return {
        content: [{ type: 'text', text: `selected ${selected.join(', ')} in ${selector}` }],
      };
    },
  );

  server.registerTool(
    'human_upload',
    {
      title: 'Upload file(s) (humanized)',
      description:
        'Attaches file(s) to a file input — moves the cursor to the control, then sets the files (never opens the OS dialog, which would hang). For safety, files are read by basename from HUMANJS_UPLOAD_DIR (default: the server working dir) — subdirectories, "../", and absolute paths are rejected, so the agent can\'t read and exfiltrate arbitrary local files. Pass the <input type="file"> selector and the filename(s).',
      inputSchema: {
        selector: z.string().describe('Selector of the file input.'),
        files: z
          .union([z.string(), z.array(z.string())])
          .describe('Filename(s) inside HUMANJS_UPLOAD_DIR — a basename only, no path components.'),
        session: sessionArg,
      },
    },
    async ({ selector, files, session }) => {
      const { human } = await sessions.get(session);
      const names = Array.isArray(files) ? files : [files];
      // Confine reads to HUMANJS_UPLOAD_DIR — upload can read+send local files,
      // so a prompt-injected path must not escape the configured directory.
      const paths = names.map((name) => resolveUploadPath(env.uploadDir, name));
      await human.upload(selector, paths);
      return {
        content: [{ type: 'text', text: `uploaded ${paths.length} file(s) to ${selector}` }],
      };
    },
  );

  server.registerTool(
    'human_press',
    {
      title: 'Press a key or chord',
      description:
        'Presses a single key (Enter, Tab, Escape, ArrowDown, …) or a chord (Mod+S, Cmd+Shift+P, Ctrl+C). "Mod" maps to Meta on Mac and Control elsewhere. Dispatches against focus — does not move the cursor; compose with human_click/human_move when you need both.',
      inputSchema: {
        key: z.string().describe('Key or chord, e.g. "Enter", "Tab", "Mod+S", "Ctrl+Shift+K".'),
        session: sessionArg,
      },
    },
    async ({ key, session }) => {
      const { human } = await sessions.get(session);
      // The library types `key` as a KeyOrChord template-literal union for
      // IDE autocomplete; any string still typechecks through its escape
      // hatch, and the library validates modifiers at runtime. MCP input is
      // a plain string, so the cast just selects that escape-hatch arm.
      await human.press(key as Parameters<typeof human.press>[0]);
      return { content: [{ type: 'text', text: `pressed ${key}` }] };
    },
  );

  server.registerTool(
    'human_scroll',
    {
      title: 'Scroll (humanized)',
      description:
        'Scrolls the page or a container with a natural velocity profile. Default scrolls one viewport down. Use `target` for presets ("natural"/"end"/"top") or an element selector to scroll into view; `by` for a relative pixel delta; `to` for an absolute position.',
      inputSchema: {
        target: z
          .string()
          .optional()
          .describe(
            'One of "natural" (one viewport), "end", "top", or an element selector to scroll until visible. Defaults to "natural". Ignored if `by` or `to` is set.',
          ),
        by: z.number().optional().describe('Relative pixel delta (negative = up/left).'),
        to: z.number().optional().describe('Absolute scroll position on the chosen axis.'),
        axis: z.enum(['x', 'y']).optional().describe('Axis to scroll. Defaults to "y".'),
        within: z
          .string()
          .optional()
          .describe('Selector of a scrollable container to scope the scroll to.'),
        session: sessionArg,
      },
    },
    async ({ target, by, to, axis, within, session }) => {
      const { human } = await sessions.get(session);
      const scrollTarget =
        by !== undefined ? { by } : to !== undefined ? { to } : (target ?? 'natural');
      const result = await human.scroll(scrollTarget, { axis, within });
      return {
        content: [
          { type: 'text', text: `scrolled ${result.from} → ${result.to} (${result.distance}px)` },
        ],
      };
    },
  );

  server.registerTool(
    'human_read',
    {
      title: 'Read dwell (humanized)',
      description:
        'Dwells as if reading the target — pause time derived from word count and the personality\'s reading speed, with a visible cursor scan across the text. Models the "user pauses to read" beat. Provide a selector OR literal text.',
      inputSchema: {
        selector: z
          .string()
          .optional()
          .describe('Selector of the text to read. Provide this OR text.'),
        text: z
          .string()
          .optional()
          .describe('Literal text to "read" (no DOM lookup). Provide this OR selector.'),
        kind: z
          .enum(['prose', 'code', 'scan'])
          .optional()
          .describe('Reading style. Auto-detected as "code" for <pre>/<code> when omitted.'),
        session: sessionArg,
      },
    },
    async ({ selector, text, kind, session }) => {
      const { human } = await sessions.get(session);
      if (selector === undefined && text === undefined) {
        throw new Error('Provide a selector or text to read.');
      }
      const readTarget = text !== undefined ? { text } : (selector as string);
      const result = await human.read(readTarget, { kind });
      return {
        content: [
          {
            type: 'text',
            text: `read ${result.words} words (${result.kind}) over ${result.durationMs}ms`,
          },
        ],
      };
    },
  );
}

/** Short human-readable description of a selector-or-point target. */
function describeTarget(selector?: string, x?: number, y?: number): string {
  if (selector !== undefined) return selector;
  if (x !== undefined && y !== undefined) return `(${x}, ${y})`;
  return 'target';
}

/**
 * A tool's one-line result, followed by anything the action noticed that
 * the agent should know — one note per line.
 */
function reply(text: string, notes: readonly string[] = []) {
  return { content: [{ type: 'text' as const, text: [text, ...notes].join('\n') }] };
}
