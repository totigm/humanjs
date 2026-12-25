/**
 * Environment-variable configuration for `@humanjs/mcp`. Every option is
 * read once at startup; runtime changes don't take effect until the MCP
 * server restarts. The `set_personality` tool is the one exception —
 * personality can flip per-session at runtime.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PresetName } from '@humanjs/core';
import { type MyBrowserName, parseMyBrowserName, type Speed } from '@humanjs/playwright';

const VALID_PRESETS: readonly PresetName[] = ['careful', 'fast', 'distracted', 'precise'] as const;
const VALID_SPEEDS: readonly Speed[] = ['human', 'fast', 'instant'] as const;

export interface McpEnv {
  /**
   * Default personality applied to every new session. Per-session overrides
   * (via `human_create_session({ personality })`) and runtime changes
   * (via `human_set_personality`) take precedence.
   */
  readonly personality: PresetName;
  /**
   * Humanization pace for new sessions. Per-session overrides (via
   * `human_create_session({ speed })`) and runtime changes (via
   * `human_set_speed`) take precedence. Defaults to `'human'` — the full
   * realistic pace. `'fast'` keeps humanized motion but quicker; `'instant'`
   * bypasses humanization entirely (straight Playwright, no visible motion).
   *
   * Note: speed changes how long each action takes to *execute* — it does
   * not affect the wait *between* actions, which is the MCP client's
   * per-call model inference, outside this server's control.
   */
  readonly speed: Speed;
  /**
   * Whether the browser launches in headless mode. Defaults to `false`
   * (visible window) because the MCP audience — Claude Desktop, Cursor,
   * Codex — runs locally where seeing the browser is the point. Override
   * with `HUMANJS_HEADLESS=true` for CI or headless workflows.
   */
  readonly headless: boolean;
  /**
   * How long an action waits for its target to become actionable before it
   * fails, in milliseconds. `HUMANJS_ACTION_TIMEOUT`, default 5000; `0`
   * waits forever.
   *
   * Shorter than Playwright's 30s on purpose. A target covered by a cookie
   * banner, disabled, or never rendered fails with an error that names the
   * cause, and an agent can act on that in seconds — dismiss the banner,
   * pick another element — instead of sitting on one call for half a
   * minute. The humanized approach itself is not counted: it is motion, not
   * waiting. Navigation keeps its own, longer limit.
   */
  readonly actionTimeoutMs: number;
  /**
   * Directory recordings and screenshots land in. Defaults to the MCP
   * server's working directory at startup time (which clients usually set to
   * the user's home or workspace dir). Tools that produce files accept a
   * plain name only, and never replace a file unless told to.
   */
  readonly outputDir: string;
  /**
   * Directory `human_upload` reads files from (`HUMANJS_UPLOAD_DIR`), or
   * `null` when it is not set, in which case the tool refuses and explains
   * how to set it. There is no default because uploading sends a file to a
   * web page, and the server's working directory is typically a home or
   * project folder full of files nobody meant to offer.
   */
  readonly uploadDir: string | null;
  /**
   * Whether `human_goto` may open `file:` URLs (`HUMANJS_ALLOW_FILE_URLS`,
   * default `false`). Everything on a page can be read back by the agent, so
   * this amounts to letting it read the disk. Useful for local HTML
   * fixtures; serving them over http does not need it.
   */
  readonly allowFileUrls: boolean;
  /**
   * Viewport for new sessions (`HUMANJS_VIEWPORT`), or `null` when it is not
   * set, in which case they get {@link DEFAULT_VIEWPORT}. Per-session
   * overrides (via `human_create_session`) and runtime resizes (via
   * `human_set_viewport`) take precedence. Bump to `1920x1080` for crisper
   * recordings. A window of the user's own browser keeps its size.
   */
  readonly viewport: Viewport | null;
  /**
   * Whether to auto-download the Chromium browser binary on first launch if
   * it's missing (the binary can't ship via npm). Defaults to `true` so
   * `npx -y @humanjs/mcp` works with zero manual setup. Set
   * `HUMANJS_AUTO_INSTALL=false` in locked-down environments where the
   * server shouldn't trigger a download — the first action then errors with
   * the manual `npx playwright install chromium` instruction instead.
   */
  readonly autoInstall: boolean;
  /**
   * How the browser is obtained, resolved from the browser-mode env vars.
   * A discriminated union so each variant carries exactly the data it needs
   * (no optional-everywhere / casts at the use sites):
   *
   * - `cdp` — a window in a browser the user started by hand, at an address
   *   (`HUMANJS_CDP_URL`). Single-session.
   * - `mine` — a window in the browser the user already has open
   *   (`HUMANJS_MY_BROWSER`), with their logins. Single-session.
   * - `persistent` — launch with a persistent profile dir
   *   (`HUMANJS_USER_DATA_DIR`, or an auto dir when `HUMANJS_PERSIST=true`)
   *   so logins survive across runs. Single-session.
   * - `ephemeral` (default) — a fresh throwaway profile each run, with
   *   isolated multi-session support.
   */
  readonly browser: BrowserConfig;
  /**
   * Playwright browser channel — e.g. `'chrome'`, `'msedge'`. Launches that
   * installed browser's binary instead of bundled Chromium. NOTE: this alone
   * does NOT reuse your existing profile/logins — it's a fresh profile unless
   * combined with a persistent dir. Your own browser is `HUMANJS_MY_BROWSER`.
   */
  readonly channel: string | undefined;
}

export interface Viewport {
  readonly width: number;
  readonly height: number;
}

/** A comfortable desktop size that fits any screen in headed mode. */
export const DEFAULT_VIEWPORT: Viewport = { width: 1440, height: 900 };

/** A window of ours in a browser the user has open, which stays open when we leave. */
export type MyBrowserConfig =
  | { readonly mode: 'mine'; readonly browser?: MyBrowserName }
  | { readonly mode: 'cdp'; readonly cdpUrl: string };

/** How the browser is obtained — see {@link McpEnv.browser}. */
export type BrowserConfig =
  | { readonly mode: 'ephemeral' }
  | { readonly mode: 'persistent'; readonly userDataDir: string }
  | MyBrowserConfig;

/** Whether the browser is the user's, and not one that we launch. */
export function isMyBrowser(config: BrowserConfig): config is MyBrowserConfig {
  return config.mode === 'mine' || config.mode === 'cdp';
}

/**
 * Reads environment variables once and freezes the result. Call from the
 * bin entry before constructing the server so any parse errors surface
 * immediately (and on stderr, where MCP clients can show them).
 */
export function readEnv(): McpEnv {
  return {
    personality: parsePersonality(process.env.HUMANJS_PERSONALITY),
    speed: parseSpeed(process.env.HUMANJS_SPEED),
    headless: parseBool(process.env.HUMANJS_HEADLESS, false),
    actionTimeoutMs: parseTimeout(process.env.HUMANJS_ACTION_TIMEOUT, DEFAULT_ACTION_TIMEOUT_MS),
    outputDir: process.env.HUMANJS_OUTPUT_DIR ?? process.cwd(),
    uploadDir: process.env.HUMANJS_UPLOAD_DIR?.trim() || null,
    allowFileUrls: parseBool(process.env.HUMANJS_ALLOW_FILE_URLS, false),
    viewport: parseViewport(process.env.HUMANJS_VIEWPORT),
    autoInstall: parseBool(process.env.HUMANJS_AUTO_INSTALL, true),
    browser: resolveBrowserConfig(),
    channel: process.env.HUMANJS_CHANNEL?.trim() || undefined,
  };
}

/** Default persistent profile dir when `HUMANJS_PERSIST=true` without an explicit path. */
export const DEFAULT_PERSIST_DIR = join(homedir(), '.humanjs', 'profile');

/**
 * Folder of the profile an agent named in `human_enable_persistence`. A name
 * can only ever lead here: choosing a directory outside `~/.humanjs`, such
 * as a real browser's profile, is left to whoever writes the config
 * (`HUMANJS_USER_DATA_DIR`).
 */
export function namedProfileDir(name: string): string {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(name)) {
    throw new Error(
      `"${name}" is not a valid profile name. Use letters, digits, "-" and "_" (at most 64), e.g. "work". To use a specific folder, the user sets HUMANJS_USER_DATA_DIR in the MCP config.`,
    );
  }
  return join(homedir(), '.humanjs', 'profiles', name);
}

/**
 * Resolves the browser-config precedence: CDP wins (you explicitly pointed at
 * a running browser), then the browser you have open, then a persistent
 * profile (explicit dir or the `HUMANJS_PERSIST` auto-dir), else ephemeral.
 */
function resolveBrowserConfig(): BrowserConfig {
  const cdpUrl = process.env.HUMANJS_CDP_URL?.trim() || undefined;
  if (cdpUrl) return { mode: 'cdp', cdpUrl };
  const mine = parseMyBrowser(process.env.HUMANJS_MY_BROWSER);
  if (mine) return mine;
  const explicitDir = process.env.HUMANJS_USER_DATA_DIR?.trim() || undefined;
  if (explicitDir) return { mode: 'persistent', userDataDir: explicitDir };
  if (parseBool(process.env.HUMANJS_PERSIST, false)) {
    return { mode: 'persistent', userDataDir: DEFAULT_PERSIST_DIR };
  }
  return { mode: 'ephemeral' };
}

function parsePersonality(raw: string | undefined): PresetName {
  if (!raw) return 'careful';
  const lower = raw.toLowerCase() as PresetName;
  if (VALID_PRESETS.includes(lower)) return lower;
  throw new Error(
    `HUMANJS_PERSONALITY="${raw}" is not a known preset. Expected one of: ${VALID_PRESETS.join(', ')}.`,
  );
}

function parseSpeed(raw: string | undefined): Speed {
  if (!raw) return 'human';
  const lower = raw.toLowerCase() as Speed;
  if (VALID_SPEEDS.includes(lower)) return lower;
  throw new Error(
    `HUMANJS_SPEED="${raw}" is not valid. Expected one of: ${VALID_SPEEDS.join(', ')}.`,
  );
}

/** Default for {@link McpEnv.actionTimeoutMs}. */
export const DEFAULT_ACTION_TIMEOUT_MS = 5000;

function parseTimeout(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw.trim());
  if (Number.isInteger(value) && value >= 0) return value;
  throw new Error(
    `HUMANJS_ACTION_TIMEOUT="${raw}" is not valid. Expected milliseconds as a whole number, e.g. "5000" (0 waits forever).`,
  );
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  const value = readBool(raw);
  if (value === null) throw new Error(`Expected a boolean ("true"/"false"), got "${raw}".`);
  return value;
}

/** Null when `raw` is something else than yes or no. */
function readBool(raw: string): boolean | null {
  const lower = raw.toLowerCase();
  if (lower === 'true' || lower === '1' || lower === 'yes') return true;
  if (lower === 'false' || lower === '0' || lower === 'no') return false;
  return null;
}

/** Yes, no, or which browser. Null when it is not to be used. */
function parseMyBrowser(raw = ''): MyBrowserConfig | null {
  const value = raw.trim();
  const wanted = value === '' ? false : readBool(value);
  if (wanted !== null) return wanted ? { mode: 'mine' } : null;
  try {
    return { mode: 'mine', browser: parseMyBrowserName(value) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `HUMANJS_MY_BROWSER="${raw}" is not valid. ${reason} Or "true", for the one that is open.`,
    );
  }
}

function parseViewport(raw: string | undefined): Viewport | null {
  if (!raw) return null;
  const match = /^\s*(\d+)\s*[x×]\s*(\d+)\s*$/i.exec(raw);
  if (!match) {
    throw new Error(
      `HUMANJS_VIEWPORT="${raw}" is invalid. Expected "WIDTHxHEIGHT", e.g. "1920x1080".`,
    );
  }
  return { width: Number(match[1]), height: Number(match[2]) };
}
