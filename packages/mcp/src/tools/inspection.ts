/**
 * Inspection tools — read page state without modifying it. Without these
 * an AI agent is flying blind between humanized actions; with them, a
 * single MCP server covers the common "act + observe" loop without
 * needing to layer Playwright MCP alongside.
 *
 * Deliberately no arbitrary-`evaluate` tool — that's a prompt-injection
 * cliff (a malicious page could trick the agent into running JS that
 * exfiltrates data). These read-only tools cover the legitimate need:
 * see the page text, discover an element's real selector / attributes,
 * grab a region's HTML. The internal `locator.evaluate` calls below run
 * fixed functions (`page-functions.ts`), never AI-supplied code.
 *
 * Whatever they return was written by the page, so it goes out through
 * `pageContent`: labelled, and bounded.
 */

import { writeFile } from 'node:fs/promises';
import { _SECRET_FIELDS } from '@humanjs/playwright';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ToolContext } from '../context';
import { assertCanWrite, resolveImageType, resolveOutputPath, writeOutput } from '../output';
import { pageContent } from '../page-content';
import { hasLostForcedColors, readAttribute, readHtml } from '../page-functions';
import { shownUrl } from '../redact';
import { takeScreenshot } from '../screenshot';
import {
  HTML_SWEEP_LIMIT,
  SWEEP_READ_TIMEOUT_MS,
  type SweepRead,
  sweepBody,
  sweepRead,
  sweepSummary,
  TEXT_SWEEP_LIMIT,
} from '../sweep';
import { overwriteArg, READS_PAGE, sessionTools, WRITES_FILE } from './define';

/** Text stays sharp at this quality, at a fraction of a PNG's size. */
const JPEG_QUALITY = 80;

const allArg = z
  .boolean()
  .optional()
  .describe(
    'Read every element the selector matches instead of just the first. Use it to sweep a page — all image sources, all row labels, all link hrefs — in one call.',
  );

/** Caps a sweep so one call can't blow the agent's context window. */
function matchLimitArg(fallback: number) {
  return z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      `With \`all\`, the maximum number of matches to return (default ${fallback}). The total number found is always reported.`,
    );
}

const offsetArg = z
  .number()
  .int()
  .min(0)
  .optional()
  .describe(
    'Where to continue in content that was too long for one answer. The answer that was cut says which offset comes next.',
  );

export function registerInspectionTools(server: McpServer, { sessions, env }: ToolContext): void {
  const tool = sessionTools(server, sessions);

  tool(
    'human_screenshot',
    {
      title: 'Screenshot the current page',
      description:
        'Captures the current page (or a specific element if `selector` is given) and returns it as image content the AI can view directly. Pass format: "jpeg" for a much smaller image when exact pixels do not matter, e.g. a photo-heavy or full page. Pass `filename` to also save it to disk (HUMANJS_OUTPUT_DIR), with inline: false to only save it.',
      annotations: WRITES_FILE,
      inputSchema: {
        selector: z
          .string()
          .optional()
          .describe('Optional selector. If omitted, captures the entire viewport.'),
        fullPage: z
          .boolean()
          .optional()
          .describe(
            'Capture the full scrollable page instead of just the viewport. Ignored if `selector` is set.',
          ),
        filename: z
          .string()
          .optional()
          .describe(
            'Optional plain filename ending in .png or .jpg (e.g. "homepage.png"), which also sets the image format. When set, the screenshot is saved to HUMANJS_OUTPUT_DIR.',
          ),
        format: z
          .enum(['png', 'jpeg'])
          .optional()
          .describe('Image format. Defaults to what `filename` ends in, else "png".'),
        inline: z
          .boolean()
          .optional()
          .describe(
            'Return the image in the answer. Default true. Pass false together with `filename` to save it without spending context on it.',
          ),
        overwrite: overwriteArg,
      },
    },
    async (session, { selector, fullPage, filename, format, inline = true, overwrite = false }) => {
      const { human, page } = session;
      // Everything about the file is checked first: a name that cannot be
      // used should say so before the page is captured, not after.
      if (!inline && filename === undefined) {
        throw new Error('inline: false needs a `filename`; there would be nothing to show for it.');
      }
      const path = filename === undefined ? null : resolveOutputPath(env.outputDir, filename);
      const type = filename === undefined ? (format ?? 'png') : resolveImageType(filename);
      if (format !== undefined && format !== type) {
        throw new Error(`"${filename}" is a ${type} filename, but format is "${format}".`);
      }
      if (path) await assertCanWrite(path, overwrite);

      const image = type === 'jpeg' ? { type, quality: JPEG_QUALITY } : { type };
      const request = { selector, fullPage, ...image };
      const buffer = await takeScreenshot(session, request, env.actionTimeoutMs);
      if (await page.locator(':root').evaluate(hasLostForcedColors)) {
        // From Chromium 159 on, capturing more than the window ends them, for
        // this image and for the page. Asking again brings them back.
        await human.emulateMedia({ forcedColors: 'active' });
        throw new Error(
          'No screenshot: this browser drops the emulated forced colors from an image larger than the window, and it would have shown the page in its normal colors. The page is in forced colors again. Capture the viewport instead (no fullPage or selector), and use human_scroll to get to the rest.',
        );
      }

      // Always pair the image with a line of text. An image-only result is
      // rendered as "Tool ran without output or errors" by MCP clients that
      // key their summary off text content, which reads as a failure even
      // though the capture succeeded.
      const scope = selector ? `element ${selector}` : fullPage ? 'full page' : 'viewport';
      const lines = [`captured ${scope} of ${shownUrl(page.url())}`];
      if (path) {
        await writeOutput(path, overwrite, (staged) => writeFile(staged, buffer));
        lines.push(`saved screenshot to ${path}`);
      }
      const text = { type: 'text' as const, text: lines.join('\n') };
      if (!inline) return [text];
      const data = buffer.toString('base64');
      return [{ type: 'image', data, mimeType: `image/${type}` }, text];
    },
  );

  tool(
    'human_page_text',
    {
      title: 'Get visible page text',
      description:
        "Returns the page's visible text (document.body.innerText). The fastest way to understand what's on screen without parsing HTML — prefer this over human_get_html unless you need element structure or attributes.",
      annotations: READS_PAGE,
      inputSchema: { offset: offsetArg },
    },
    async ({ human, page }, { offset }) => pageContent(page.url(), await human.pageText(), offset),
  );

  tool(
    'human_outline',
    {
      title: 'Page outline (accessibility tree)',
      description:
        'Returns a compact accessibility-tree outline of the page (or a region) — every interactive element and landmark by its ARIA role + accessible name, as YAML (e.g. `- button "Sign in"`, `- textbox "Email"`). The most token-efficient way to see what is actionable and pick a selector: the names map directly to getByRole / accessible-name selectors. Prefer this over human_get_html for "what can I click or fill"; use human_screenshot when you need the visual layout.',
      annotations: READS_PAGE,
      inputSchema: {
        selector: z
          .string()
          .optional()
          .describe('Optional region selector to scope the outline. Omit for the whole page.'),
        offset: offsetArg,
      },
    },
    async ({ human, page }, { selector, offset }) =>
      pageContent(page.url(), await human.outline(selector), offset),
  );

  tool(
    'human_get_text',
    {
      title: "Get an element's text",
      description:
        "Returns the innerText of the first element matching `selector` — a specific label, price, status, or message. Set `all` to read every match instead, e.g. every row's title in a table; a sweep reports each match in document order, including ones that are not currently visible.",
      annotations: READS_PAGE,
      inputSchema: {
        selector: z.string().describe('Selector of the element to read.'),
        all: allArg,
        limit: matchLimitArg(TEXT_SWEEP_LIMIT),
        offset: offsetArg,
      },
    },
    async ({ page }, { selector, all, limit, offset }) => {
      if (!all) {
        return pageContent(page.url(), await page.locator(selector).first().innerText(), offset);
      }
      const elements = await page.locator(selector).all();
      const shown = elements.slice(0, limit ?? TEXT_SWEEP_LIMIT);
      const readings = await sweepRead(shown, (element) =>
        element.innerText({ timeout: SWEEP_READ_TIMEOUT_MS }),
      );
      const body = sweepBody(readings, (value) => value);
      return sweepAnswer(page.url(), body, readings, elements.length, selector, offset);
    },
  );

  tool(
    'human_get_attribute',
    {
      title: "Get an element's attribute",
      description:
        "Returns the value of an attribute on the first element matching `selector` (or reports it is absent). Handy for reading aria-label, data-*, href, value, disabled state, etc. — often how you confirm an icon-only button's purpose. Set `all` to collect the attribute across every match, which is the compact way to extract every image source or link target on a page.",
      annotations: READS_PAGE,
      inputSchema: {
        selector: z.string().describe('Selector of the element.'),
        attribute: z.string().describe('Attribute name, e.g. "aria-label", "href", "data-state".'),
        all: allArg,
        limit: matchLimitArg(TEXT_SWEEP_LIMIT),
        offset: offsetArg,
      },
    },
    async ({ page }, { selector, attribute, all, limit, offset }) => {
      const reading = { name: attribute, secretFields: _SECRET_FIELDS };
      if (!all) {
        const value = await page.locator(selector).first().evaluate(readAttribute, reading);
        return value === null
          ? `${selector} has no attribute "${attribute}"`
          : pageContent(page.url(), `${attribute}="${value}"`, offset);
      }
      const elements = await page.locator(selector).all();
      const shown = elements.slice(0, limit ?? TEXT_SWEEP_LIMIT);
      const readings = await sweepRead(shown, (element) =>
        element.evaluate(readAttribute, reading, { timeout: SWEEP_READ_TIMEOUT_MS }),
      );
      // A missing attribute is reported per element rather than dropped:
      // "which of these has no href" is usually the interesting answer —
      // and it is a different answer from "this one could not be read".
      const body = sweepBody(readings, (value) => value ?? '(absent)');
      return sweepAnswer(page.url(), body, readings, elements.length, selector, offset);
    },
  );

  tool(
    'human_get_html',
    {
      title: "Get an element's HTML",
      description:
        'Returns the outerHTML of the first element matching `selector` — the element plus its children, including its own attributes (class, aria-label, etc.). The go-to tool for discovering the real selector of a control with no obvious text. Target a specific region; full-page HTML is large. Set `all` to dump every match, but prefer human_get_attribute with `all` when you only need one attribute from each — it returns the same information for a fraction of the tokens.',
      annotations: READS_PAGE,
      inputSchema: {
        selector: z.string().describe('Selector of the region to dump. Target narrowly.'),
        all: allArg,
        limit: matchLimitArg(HTML_SWEEP_LIMIT),
        offset: offsetArg,
      },
    },
    async ({ page }, { selector, all, limit, offset }) => {
      if (!all) {
        const html = await page.locator(selector).first().evaluate(readHtml, _SECRET_FIELDS);
        return pageContent(page.url(), html, offset);
      }
      // Capped tighter than the other sweeps: a handful of outerHTML dumps
      // is already a lot of tokens.
      const elements = await page.locator(selector).all();
      const shown = elements.slice(0, limit ?? HTML_SWEEP_LIMIT);
      const readings = await sweepRead(shown, (element) =>
        element.evaluate(readHtml, _SECRET_FIELDS, { timeout: SWEEP_READ_TIMEOUT_MS }),
      );
      const body = sweepBody(readings, (value) => value, '\n\n');
      return sweepAnswer(page.url(), body, readings, elements.length, selector, offset);
    },
  );
}

/** The answer of a tool that read every match: what it read, then how much. */
function sweepAnswer(
  url: string,
  body: string,
  readings: readonly SweepRead<unknown>[],
  total: number,
  selector: string,
  offset?: number,
): string {
  if (total === 0) return `No elements matched ${selector}`;
  return `${pageContent(url, body, offset)}\n${sweepSummary(readings, total, selector)}`;
}
