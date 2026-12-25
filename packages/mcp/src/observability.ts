/**
 * Per-session observability buffers — console messages and network activity.
 *
 * An agent driving the browser is otherwise blind to everything the page
 * reports about itself: a failed image, a CORS rejection, an uncaught
 * error. Screenshots don't show it and page text doesn't contain it, so
 * without these the only recourse is guessing, or reaching for `curl`
 * outside the browser — which doesn't reproduce the browser's own request
 * context and so misses exactly the failures worth seeing.
 *
 * Both buffers are bounded ring buffers: a long session on a chatty page
 * must not grow without limit. When the cap is hit the oldest entries are
 * dropped and the drop count is reported alongside the results, because
 * "no errors found" and "no errors left in the buffer" are very different
 * answers and an agent must be able to tell them apart.
 *
 * These are read-only observers. They never execute page-supplied code —
 * see the note at the top of `tools/inspection.ts`. Credentials in URLs are
 * masked on the way in, so they are not even held in memory.
 */

import { runInNewContext } from 'node:vm';
import type { ConsoleMessage, Page, Request, Response } from 'playwright';
import { labelPageContent, PAGE_CONTENT_LIMIT } from './page-content';
import { redactUrl, redactUrls } from './redact';

/** A console message, or an uncaught page error (level `'pageerror'`). */
export interface ConsoleEntry {
  /** Console type: `log`, `info`, `warn`, `error`, `debug`, … or `pageerror`. */
  readonly level: string;
  readonly text: string;
  /** Source location (`file:line:col`) when the browser reports one. */
  readonly source: string | null;
  /** Epoch ms. */
  readonly at: number;
}

/** A completed network response, or a request that failed before responding. */
export interface NetworkEntry {
  readonly method: string;
  readonly url: string;
  /** HTTP status, or `null` when the request failed before a response. */
  readonly status: number | null;
  /** Playwright's failure text (DNS, CORS, aborted, …), else `null`. */
  readonly failure: string | null;
  /** Playwright resource type: `document`, `xhr`, `fetch`, `image`, … */
  readonly resourceType: string;
  /** Epoch ms the response/failure was observed. */
  readonly at: number;
  /** Round-trip in ms, when the request start was observed. */
  readonly ms: number | null;
}

/**
 * Fixed-capacity FIFO buffer. Oldest entries fall off the front once the
 * cap is reached; {@link dropped} counts how many were lost so callers can
 * say so instead of silently under-reporting.
 */
export class RingBuffer<T> {
  private items: T[] = [];
  private droppedCount = 0;

  constructor(private readonly limit: number) {
    if (limit < 1) throw new Error(`RingBuffer limit must be >= 1, got ${limit}`);
  }

  push(item: T): void {
    this.items.push(item);
    if (this.items.length > this.limit) {
      this.items.shift();
      this.droppedCount += 1;
    }
  }

  toArray(): readonly T[] {
    return this.items;
  }

  /** Entries evicted because the buffer was full. */
  get dropped(): number {
    return this.droppedCount;
  }

  get size(): number {
    return this.items.length;
  }

  clear(): void {
    this.items = [];
    this.droppedCount = 0;
  }
}

/** How many entries each buffer holds before evicting the oldest. */
export const CONSOLE_BUFFER_LIMIT = 500;
export const NETWORK_BUFFER_LIMIT = 500;

/** Console levels treated as "problems" by `onlyErrors`. */
const ERROR_LEVELS = new Set(['error', 'pageerror']);

/**
 * Characters kept of one console message or URL. A page can log a whole
 * document, and the buffers hold hundreds of entries for as long as the
 * session lives.
 */
const ENTRY_LIMIT = 2000;

function capEntry(text: string): string {
  if (text.length <= ENTRY_LIMIT) return text;
  return `${text.slice(0, ENTRY_LIMIT)}… (${text.length - ENTRY_LIMIT} more characters)`;
}

/** How long a filter may take over the whole buffer. Honest ones need under 1ms. */
const MATCH_TIMEOUT_MS = 250;

/**
 * Tells which of `texts` match a filter supplied by the agent, a
 * case-insensitive regular expression.
 *
 * Some patterns take longer than anyone can wait on some texts, the pattern
 * comes from the model and the texts from a page, and JavaScript offers no
 * way to stop a regex that is running. Except in `vm`, whose timeout
 * interrupts whatever the script is doing. That is all it is used for here:
 * the script is this constant, and pattern and texts are only data to it.
 *
 * Both ways a pattern can be wrong are mistakes by the caller, not server
 * faults, so they fail with a message that says how to fix them.
 */
export function matchTexts(pattern: string, texts: readonly string[]): readonly boolean[] {
  try {
    return runInNewContext(
      "const regex = new RegExp(pattern, 'i'); texts.map((text) => regex.test(text))",
      { pattern, texts },
      { timeout: MATCH_TIMEOUT_MS },
    );
  } catch (error) {
    // Thrown in another context, so `instanceof Error` does not hold.
    const { code, message } = error as { code?: string; message?: string };
    if (code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
      throw new Error(
        `\`pattern\` took too long to match and was stopped. Use a simpler one, without a repetition inside another: a short, distinctive piece of text ("cors", "\\.png$") is usually enough.`,
      );
    }
    throw new Error(
      `Invalid \`pattern\` regular expression: ${message}. Pass a valid JS regex (it is matched case-insensitively), or omit \`pattern\` to see everything.`,
    );
  }
}

/** Which part of the matching entries to return: the newest, by default. */
interface Slice {
  readonly limit?: number;
  /** How many of the newest matches to skip, to page back through older ones. */
  readonly offset?: number;
}

export interface ConsoleQuery extends Slice {
  readonly pattern?: string;
  readonly onlyErrors?: boolean;
}

export interface NetworkQuery extends Slice {
  readonly pattern?: string;
  readonly onlyFailures?: boolean;
  /** Keep only responses with this exact HTTP status. */
  readonly status?: number;
}

/** Result of a buffer query: the slice to show, plus what it was drawn from. */
export interface QueryResult<T> {
  readonly entries: readonly T[];
  /** How many of the newest matches were skipped. */
  readonly offset: number;
  /** Entries matching the filter, before `limit` was applied. */
  readonly matched: number;
  /** Entries in the buffer before filtering. */
  readonly total: number;
  /** Entries evicted from the buffer entirely. */
  readonly dropped: number;
}

export function queryConsole(
  buffer: RingBuffer<ConsoleEntry>,
  query: ConsoleQuery,
): QueryResult<ConsoleEntry> {
  const candidates = buffer
    .toArray()
    .filter((entry) => !query.onlyErrors || ERROR_LEVELS.has(entry.level));
  return select(buffer, candidates, query, (entry) => entry.text);
}

export function queryNetwork(
  buffer: RingBuffer<NetworkEntry>,
  query: NetworkQuery,
): QueryResult<NetworkEntry> {
  const candidates = buffer
    .toArray()
    .filter(
      (entry) =>
        (!query.onlyFailures || isFailure(entry)) &&
        (query.status === undefined || entry.status === query.status),
    );
  return select(buffer, candidates, query, (entry) => entry.url);
}

/** Applies the pattern, then the slice, to the entries the other filters let through. */
function select<T>(
  buffer: RingBuffer<T>,
  candidates: readonly T[],
  { pattern, limit, offset = 0 }: Slice & { readonly pattern?: string },
  textOf: (entry: T) => string,
): QueryResult<T> {
  let matches = candidates;
  if (pattern) {
    const matched = matchTexts(pattern, candidates.map(textOf));
    matches = candidates.filter((_, index) => matched[index]);
  }
  // Recency is what matters when debugging: the failure you just triggered
  // is at the end, not the start.
  const end = Math.max(0, matches.length - offset);
  const start = limit === undefined ? 0 : Math.max(0, end - limit);
  return {
    entries: matches.slice(start, end),
    offset,
    matched: matches.length,
    total: buffer.size,
    dropped: buffer.dropped,
  };
}

/** A request that never responded, or answered 4xx/5xx. */
export function isFailure(entry: NetworkEntry): boolean {
  if (entry.failure !== null) return true;
  return entry.status !== null && entry.status >= 400;
}

/**
 * Renders a console query as compact text for the agent. The entries are
 * labelled as content of the page at `url`, which wrote them.
 *
 * The footer is not decoration: it distinguishes "the page logged nothing"
 * from "the buffer overflowed and the evidence is gone", which changes what
 * the agent should do next.
 */
export function formatConsole(result: QueryResult<ConsoleEntry>, url: string): string {
  return format('message', 'console messages', result, url, (entry) => {
    const where = entry.source ? `  (${entry.source})` : '';
    return `[${entry.level}] ${entry.text}${where}`;
  });
}

/** Renders a network query as compact text for the agent. */
export function formatNetwork(result: QueryResult<NetworkEntry>, url: string): string {
  return format('request', 'network requests', result, url, (entry) => {
    const status = entry.failure !== null ? `FAILED (${entry.failure})` : String(entry.status);
    const timing = entry.ms === null ? '' : ` ${entry.ms}ms`;
    return `${status} ${entry.method} ${entry.url} [${entry.resourceType}]${timing}`;
  });
}

function format<T>(
  noun: string,
  plural: string,
  result: QueryResult<T>,
  url: string,
  line: (entry: T) => string,
): string {
  if (result.entries.length === 0) return emptyMessage(plural, result);
  const lines = newestThatFit(result.entries.map(line));
  return `${labelPageContent(url, lines.join('\n'))}\n${summary(noun, result, lines.length)}`;
}

/** Drops lines from the front until the rest fits in one answer. */
function newestThatFit(lines: readonly string[]): readonly string[] {
  let size = 0;
  let first = lines.length;
  while (first > 0) {
    size += (lines[first - 1] as string).length + 1;
    if (size > PAGE_CONTENT_LIMIT && first < lines.length) break;
    first -= 1;
  }
  return lines.slice(first);
}

function emptyMessage(noun: string, result: QueryResult<unknown>): string {
  if (result.total === 0 && result.dropped === 0) {
    return `No ${noun} captured yet for this session.`;
  }
  if (result.matched > 0) {
    return `No ${noun} at offset ${result.offset}: only ${result.matched} matched the filter.`;
  }
  const dropped =
    result.dropped > 0
      ? ` ${result.dropped} older ${noun} were dropped from the buffer, so this is not proof they never happened.`
      : '';
  return `No ${noun} matched the filter (${result.total} in the buffer).${dropped}`;
}

function summary(noun: string, result: QueryResult<unknown>, shown: number): string {
  const { matched, offset, total, dropped } = result;
  const count =
    shown === matched
      ? `${matched} matching ${noun}${matched === 1 ? '' : 's'}`
      : `showing ${offset === 0 ? `the ${shown} most recent` : shown} of ${matched} matching ${noun}s`;
  const parts = [`— ${count} of ${total} captured`];
  if (offset + shown < matched) parts.push(`pass offset: ${offset + shown} for the ones before`);
  if (dropped > 0) parts.push(`${dropped} older dropped (buffer full)`);
  return parts.join('; ');
}

/** The pair of buffers a session observes through, and how to stop. */
export interface SessionObservers {
  readonly console: RingBuffer<ConsoleEntry>;
  readonly network: RingBuffer<NetworkEntry>;
  /**
   * True once the page's renderer has crashed. Playwright keeps such a page
   * open, and every call on it fails from then on.
   */
  readonly crashed: boolean;
  /**
   * Unsubscribes the page listeners. Idempotent.
   *
   * Not optional: in `cdp` mode a session closes *without* closing the
   * page, because the browser belongs to the user. Listeners left behind
   * would go on filling buffers nothing can read, and the eleventh
   * session on a shared page trips Node's max-listeners warning.
   */
  readonly detach: () => void;
}

/**
 * Subscribes to a page's console and network events, filling bounded
 * buffers the inspection tools read from later.
 *
 * Listeners live as long as the session, so events raised between tool
 * calls — which is most of them — are still captured. Playwright keeps
 * page listeners across navigations, so a `goto` does not silently stop
 * the recording. They are removed by {@link SessionObservers.detach},
 * which the session manager calls on close.
 *
 * Request start times live in a `WeakMap` keyed by the request object: it
 * gives round-trip timing without an unbounded Map of requests that never
 * completed, since entries vanish when the request is garbage collected.
 */
export function attachObservers(page: Page): SessionObservers {
  const consoleBuffer = new RingBuffer<ConsoleEntry>(CONSOLE_BUFFER_LIMIT);
  const networkBuffer = new RingBuffer<NetworkEntry>(NETWORK_BUFFER_LIMIT);
  const startedAt = new WeakMap<object, number>();

  // Named rather than inline so `detach` can hand the same references
  // back to `page.off` — an inline arrow cannot be unsubscribed.
  const onConsole = (message: ConsoleMessage): void => {
    const location = message.location();
    const source = location.url
      ? `${redactUrl(location.url)}:${location.lineNumber}:${location.columnNumber}`
      : null;
    consoleBuffer.push({
      level: message.type(),
      text: capEntry(redactUrls(message.text())),
      source: source && capEntry(source),
      at: Date.now(),
    });
  };

  // An uncaught exception never reaches page.on('console'), and it is the
  // single most useful thing to surface — so it is folded into the same
  // buffer under its own level rather than needing a separate tool.
  const onPageError = (error: Error): void => {
    consoleBuffer.push({
      level: 'pageerror',
      text: capEntry(redactUrls(error.stack ?? `${error.name}: ${error.message}`)),
      source: null,
      at: Date.now(),
    });
  };

  const onRequest = (request: Request): void => {
    startedAt.set(request, Date.now());
  };

  const onResponse = (response: Response): void => {
    const request = response.request();
    const start = startedAt.get(request);
    networkBuffer.push({
      method: request.method(),
      url: capEntry(redactUrl(response.url())),
      status: response.status(),
      failure: null,
      resourceType: request.resourceType(),
      at: Date.now(),
      ms: start === undefined ? null : Date.now() - start,
    });
  };

  const onRequestFailed = (request: Request): void => {
    const start = startedAt.get(request);
    networkBuffer.push({
      method: request.method(),
      url: capEntry(redactUrl(request.url())),
      status: null,
      failure: request.failure()?.errorText ?? 'request failed',
      resourceType: request.resourceType(),
      at: Date.now(),
      ms: start === undefined ? null : Date.now() - start,
    });
  };

  let crashed = false;
  const onCrash = (): void => {
    crashed = true;
  };

  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  page.on('request', onRequest);
  page.on('response', onResponse);
  page.on('requestfailed', onRequestFailed);
  page.on('crash', onCrash);

  let detached = false;

  return {
    console: consoleBuffer,
    network: networkBuffer,
    get crashed() {
      return crashed;
    },
    detach: () => {
      if (detached) return;
      detached = true;
      page.off('console', onConsole);
      page.off('pageerror', onPageError);
      page.off('request', onRequest);
      page.off('response', onResponse);
      page.off('requestfailed', onRequestFailed);
      page.off('crash', onCrash);
    },
  };
}
