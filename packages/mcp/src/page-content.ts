/**
 * How text that comes from a page is handed to the agent.
 *
 * It is written by whoever runs the site, and lands in the same context as
 * what the user asked for. So it is marked as what it is, with its address,
 * and it is bounded: one long page must not fill the agent's context.
 */

import { randomBytes } from 'node:crypto';
import { shownUrl } from './redact';

/**
 * Characters of page content in one answer, some 5,000 tokens. Clients warn
 * about, cut or refuse tool answers not far above that.
 */
export const PAGE_CONTENT_LIMIT = 20_000;

/**
 * Marks `text` as content of the page at `url`. The closing tag carries an
 * ID that is new each time, so a page cannot write one itself and have the
 * text after it pass for the server's.
 */
export function labelPageContent(url: string, text: string): string {
  const id = randomBytes(4).toString('hex');
  const address = JSON.stringify(shownUrl(url));
  return `<page-content id="${id}" url=${address}>\n${text}\n</page-content id="${id}">`;
}

/**
 * A labelled part of `text`, starting at `offset` and at most
 * {@link PAGE_CONTENT_LIMIT} long, followed by how to get the next part if
 * there is one.
 */
export function pageContent(url: string, text: string, offset = 0): string {
  if (offset > 0 && offset >= text.length) {
    return `Nothing at offset ${offset}: this content has ${text.length} characters.`;
  }
  let end = Math.min(offset + PAGE_CONTENT_LIMIT, text.length);
  // Not between the two halves of an emoji.
  if (end < text.length && /[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end -= 1;
  const label = labelPageContent(url, text.slice(offset, end));
  if (offset === 0 && end === text.length) return label;
  const next = end < text.length ? `; pass offset: ${end} for more` : ', the end';
  return `${label}\n— characters ${offset} to ${end} of ${text.length}${next}`;
}
