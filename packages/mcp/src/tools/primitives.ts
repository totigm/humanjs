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

import type { KeyOrChord } from '@humanjs/playwright';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ToolContext } from '../context';
import { assertNavigable } from '../navigation';
import { resolveUploadPath } from '../output';
import { shownUrl } from '../redact';
import { ACTS, MOVES, sessionTools } from './define';
import { resolveTarget, targetFields } from './targets';

export function registerPrimitiveTools(server: McpServer, { sessions, env }: ToolContext): void {
  const tool = sessionTools(server, sessions);

  tool(
    'human_goto',
    {
      title: 'Navigate to URL',
      description:
        "Navigates the session's page to a URL. Equivalent to a user typing a URL in the address bar. Takes http and https URLs, and about:blank.",
      annotations: ACTS,
      inputSchema: {
        url: z.string().url().describe('Absolute URL to navigate to.'),
      },
    },
    async ({ human }, { url }) => {
      assertNavigable(url, env.allowFileUrls);
      await human.goto(url);
      return `navigated to ${shownUrl(url)}`;
    },
  );

  tool(
    'human_click',
    {
      title: 'Click (humanized)',
      description:
        'Moves the cursor to the target along a humanized Bezier path and clicks. Target is a selector OR x/y coordinates — use coordinates for icon-only buttons or anything with no clean selector that you can see in a screenshot.',
      annotations: ACTS,
      inputSchema: targetFields,
    },
    async (session, { selector, x, y }) => {
      const target = resolveTarget({ selector, x, y });
      await session.human.click(target);
      await session.waitForNewTab();
      return `clicked ${describeTarget(selector, x, y)}`;
    },
  );

  tool(
    'human_rightClick',
    {
      title: 'Right-click (humanized)',
      description:
        'Right-clicks the target to open a context menu. Same motion as human_click; only the dispatched button differs. Target is a selector OR x/y coordinates.',
      annotations: ACTS,
      inputSchema: targetFields,
    },
    async ({ human }, { selector, x, y }) => {
      const target = resolveTarget({ selector, x, y });
      await human.rightClick(target);
      return `right-clicked ${describeTarget(selector, x, y)}`;
    },
  );

  tool(
    'human_doubleClick',
    {
      title: 'Double-click (humanized)',
      description:
        'Double-clicks the target — same humanized motion as human_click, but two presses within the OS double-click window. Use for things that open/activate on double-click (list rows, file items, editable cells). Target is a selector OR x/y coordinates.',
      annotations: ACTS,
      inputSchema: targetFields,
    },
    async (session, { selector, x, y }) => {
      const target = resolveTarget({ selector, x, y });
      await session.human.doubleClick(target);
      await session.waitForNewTab();
      return `double-clicked ${describeTarget(selector, x, y)}`;
    },
  );

  tool(
    'human_hover',
    {
      title: 'Hover an element (humanized)',
      description:
        'Moves the cursor to an element and settles on it (no click), letting hover-triggered UI fire — tooltips, dropdowns. Element-bound only; for positioning the cursor at coordinates without an element, use human_move.',
      annotations: MOVES,
      inputSchema: {
        selector: z.string().describe('Selector of the element to hover.'),
      },
    },
    async ({ human }, { selector }) => {
      await human.hover(selector);
      return `hovered ${selector}`;
    },
  );

  tool(
    'human_move',
    {
      title: 'Move the cursor (humanized)',
      description:
        'Moves the cursor to a target along a Bezier path with no click and no settle dwell — pure positioning. Useful before a keyboard action, for canvas work, or cinematic beats. Target is a selector OR x/y coordinates.',
      annotations: MOVES,
      inputSchema: targetFields,
    },
    async ({ human }, { selector, x, y }) => {
      const target = resolveTarget({ selector, x, y });
      await human.move(target);
      return `moved to ${describeTarget(selector, x, y)}`;
    },
  );

  tool(
    'human_drag',
    {
      title: 'Drag (humanized)',
      description:
        'Drags from one location to another — cursor → source, mousedown, source → destination, mouseup, all humanized. Each endpoint is a selector OR x/y coordinates (use coordinates for sliders, canvas, SVG handles).',
      annotations: ACTS,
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
      },
    },
    async ({ human }, { fromSelector, fromX, fromY, toSelector, toX, toY }) => {
      const from = resolveTarget({ selector: fromSelector, x: fromX, y: fromY });
      const to = resolveTarget({ selector: toSelector, x: toX, y: toY });
      await human.drag(from, to);
      return `dragged ${describeTarget(fromSelector, fromX, fromY)} → ${describeTarget(toSelector, toX, toY)}`;
    },
  );

  tool(
    'human_type',
    {
      title: 'Type text (humanized)',
      description:
        'Clicks the element to focus it, then types with humanized per-key rhythm. The current personality controls speed, typo probability, and corrections (HUMANJS_PERSONALITY / human_set_personality). If this types into a search/filter, the results re-render (often debounced) — use a specific selector for the result, as the list shifts as it filters.',
      annotations: ACTS,
      inputSchema: {
        selector: z.string().describe('Selector of the input/textarea/contenteditable.'),
        value: z.string().describe('Text to type. May contain newlines.'),
      },
    },
    async ({ human }, { selector, value }) => {
      await human.type(selector, value);
      return `typed ${value.length} chars into ${selector}`;
    },
  );

  tool(
    'human_paste',
    {
      title: 'Paste text (one shot)',
      description:
        'Inserts text in one shot (the Cmd-V semantic) — focuses the field, then sets the whole value via insertText with no per-key timing. Use for long strings where humanized typing would be slow. Does not fire the page paste event.',
      annotations: ACTS,
      inputSchema: {
        selector: z.string().describe('Selector of the field to paste into.'),
        value: z.string().describe('Text to insert.'),
      },
    },
    async ({ human }, { selector, value }) => {
      await human.paste(selector, value);
      return `pasted ${value.length} chars into ${selector}`;
    },
  );

  tool(
    'human_clear',
    {
      title: 'Clear a field (humanized)',
      description:
        'Clears a text field (input/textarea/contenteditable) with a real keyboard gesture — click to focus, select-all, then delete — firing the input events the page expects. Use before human_type when you need to replace an existing value rather than append to it.',
      annotations: ACTS,
      inputSchema: {
        selector: z.string().describe('Selector of the field to clear.'),
      },
    },
    async ({ human }, { selector }) => {
      await human.clear(selector);
      return `cleared ${selector}`;
    },
  );

  tool(
    'human_selectText',
    {
      title: 'Select an element’s text (humanized)',
      description:
        'Selects (highlights) text inside an element — moves the cursor to it, then selects. By default selects all of the element’s text; pass `text` to select just that substring (found inside the element, whitespace-tolerant, first match). If it is not there, the whole element is selected and the answer says so. Use before copying, replacing, or triggering a highlight menu.',
      annotations: MOVES,
      inputSchema: {
        selector: z.string().describe('Selector of the element whose text to select.'),
        text: z
          .string()
          .optional()
          .describe('Optional substring to select instead of the element’s whole text.'),
      },
    },
    async ({ human, page }, { selector, text }) => {
      await human.selectText(selector, text === undefined ? undefined : { text });
      if (text === undefined) return `selected text in ${selector}`;
      const wanted = collapse(text);
      const found = wanted && collapse(await page.locator(selector).textContent()).includes(wanted);
      return found
        ? `selected "${text}" in ${selector}`
        : `"${text}" is not in ${selector}, so all of its text was selected instead`;
    },
  );

  tool(
    'human_check',
    {
      title: 'Check a box (humanized)',
      description:
        'Ticks a checkbox or radio — moves the cursor to it and clicks, but only if it is not already checked (a real user does not re-click a ticked box). Verifies the resulting state. Pass the checkbox/radio input itself (or a [role=checkbox]) — not a wrapping <label> — so the current state can be read and the click stays idempotent.',
      annotations: ACTS,
      inputSchema: {
        selector: z.string().describe('Selector of the checkbox/radio input.'),
      },
    },
    async ({ human }, { selector }) => {
      await human.check(selector);
      return `checked ${selector}`;
    },
  );

  tool(
    'human_uncheck',
    {
      title: 'Uncheck a box (humanized)',
      description:
        'Unticks a checkbox — humanized click only if currently checked. Radios cannot be unchecked by clicking (select a different option instead). Pass the checkbox input itself (or a [role=checkbox]) — not a wrapping <label> — so its state can be read and the click stays idempotent.',
      annotations: ACTS,
      inputSchema: {
        selector: z.string().describe('Selector of the checkbox input.'),
      },
    },
    async ({ human }, { selector }) => {
      await human.uncheck(selector);
      return `unchecked ${selector}`;
    },
  );

  tool(
    'human_selectOption',
    {
      title: 'Select dropdown option (humanized)',
      description:
        "Chooses option(s) in a native <select> — moves the cursor to the dropdown, then sets the value (native selects open an OS menu automation can't drive, so the value is set programmatically, firing change/input). For custom DOM dropdowns, use human_click on the rendered options instead. Match by value(s); pass one string or an array for multi-selects.",
      annotations: ACTS,
      inputSchema: {
        selector: z.string().describe('Selector of the <select> element.'),
        values: z
          .union([z.string(), z.array(z.string())])
          .describe('Option value, or array of values for a multi-select.'),
      },
    },
    async ({ human }, { selector, values }) => {
      const selected = await human.selectOption(selector, values);
      // The values are the page's: quoted, they stay on this line.
      const quoted = selected.map((value) => JSON.stringify(value.slice(0, 100)));
      return `selected ${quoted.join(', ')} in ${selector}`;
    },
  );

  tool(
    'human_upload',
    {
      title: 'Upload file(s) (humanized)',
      description:
        'Attaches file(s) to a file input — moves the cursor to the control, then sets the files (never opens the OS dialog, which would hang). Files are read from HUMANJS_UPLOAD_DIR, the one folder the user set aside for uploads; without it this tool explains how to set it. Pass the <input type="file"> selector and the filename(s).',
      annotations: ACTS,
      inputSchema: {
        selector: z.string().describe('Selector of the file input.'),
        files: z
          .union([z.string(), z.array(z.string())])
          .describe('Name(s) of files in HUMANJS_UPLOAD_DIR: plain names, no path components.'),
      },
    },
    async ({ human }, { selector, files }) => {
      const names = Array.isArray(files) ? files : [files];
      const paths = await Promise.all(names.map((name) => resolveUploadPath(env.uploadDir, name)));
      await human.upload(selector, paths);
      return `uploaded ${paths.length} file(s) to ${selector}`;
    },
  );

  tool(
    'human_press',
    {
      title: 'Press a key or chord',
      description:
        'Presses a single key (Enter, Tab, Escape, ArrowDown, …) or a chord (Mod+S, Cmd+Shift+P, Ctrl+C). "Mod" maps to Meta on Mac and Control elsewhere. Dispatches against focus — does not move the cursor; compose with human_click/human_move when you need both.',
      annotations: ACTS,
      inputSchema: {
        key: z.string().describe('Key or chord, e.g. "Enter", "Tab", "Mod+S", "Ctrl+Shift+K".'),
      },
    },
    async (session, { key }) => {
      // The library types `key` as a KeyOrChord template-literal union for
      // IDE autocomplete; any string still typechecks through its escape
      // hatch, and the library validates modifiers at runtime. MCP input is
      // a plain string, so the cast just selects that escape-hatch arm.
      await session.human.press(key as KeyOrChord);
      await session.waitForNewTab();
      return `pressed ${key}`;
    },
  );

  tool(
    'human_scroll',
    {
      title: 'Scroll (humanized)',
      description:
        'Scrolls the page or a container with a natural velocity profile. Default scrolls one viewport down. Use `target` for presets ("natural"/"end"/"top") or an element selector to scroll into view; `by` for a relative pixel delta; `to` for an absolute position.',
      annotations: MOVES,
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
        block: z
          .enum(['start', 'center', 'end', 'nearest'])
          .optional()
          .describe(
            'Where an element given as `target` ends up in the viewport. "center" keeps it clear of sticky headers and footers.',
          ),
      },
    },
    async ({ human }, { target, by, to, axis, within, block }) => {
      const scrollTarget =
        by !== undefined ? { by } : to !== undefined ? { to } : (target ?? 'natural');
      const result = await human.scroll(scrollTarget, { axis, within, block });
      return `scrolled ${result.from} → ${result.to} (${result.distance}px)`;
    },
  );

  tool(
    'human_read',
    {
      title: 'Read dwell (humanized)',
      description:
        'Dwells as if reading the target — pause time derived from word count and the personality\'s reading speed, with a visible cursor scan across the text. Models the "user pauses to read" beat. Provide a selector OR literal text.',
      annotations: MOVES,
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
      },
    },
    async ({ human }, { selector, text, kind }) => {
      if (selector === undefined && text === undefined) {
        throw new Error('Provide a selector or text to read.');
      }
      const readTarget = text !== undefined ? { text } : (selector as string);
      const result = await human.read(readTarget, { kind });
      return `read ${result.words} words (${result.kind}) over ${Math.round(result.durationMs)}ms`;
    },
  );
}

/** Text the way "select text" compares it: whitespace does not count. */
function collapse(text: string | null): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

/** Short human-readable description of a selector-or-point target. */
function describeTarget(selector?: string, x?: number, y?: number): string {
  if (selector !== undefined) return selector;
  if (x !== undefined && y !== undefined) return `(${x}, ${y})`;
  return 'target';
}
