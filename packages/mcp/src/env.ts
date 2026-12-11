/**
 * Environment-variable configuration for `@humanjs/mcp`. Every option is
 * read once at startup; runtime changes don't take effect until the MCP
 * server restarts. The `set_personality` tool is the one exception —
 * personality can flip per-session at runtime.
 */

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  type PersonalityConfig,
  type PersonalityExtension,
  type PresetName,
  resolvePersonality,
} from '@humanjs/core';
import type { Speed } from '@humanjs/playwright';

const VALID_PRESETS: readonly PresetName[] = ['careful', 'fast', 'distracted', 'precise'] as const;
const VALID_SPEEDS: readonly Speed[] = ['human', 'fast', 'instant'] as const;
const VALID_ENGINES: readonly BrowserEngine[] = ['chromium', 'firefox', 'camoufox'] as const;

/**
 * Which browser engine to launch:
 *
 * - `chromium` (default) — Playwright's bundled Chromium.
 * - `firefox` — Playwright's own Firefox build.
 * - `camoufox` — the Camoufox Firefox build, launched through the optional
 *   `camoufox` package (it draws a device identity and applies it in C++).
 *   Opt-in: requires `HUMANJS_BROWSER=camoufox` and the `camoufox` optional
 *   dependency present, which `npx` installs by default.
 */
export type BrowserEngine = 'chromium' | 'firefox' | 'camoufox';

export interface McpEnv {
  /**
   * Default personality applied to every new session. Per-session overrides
   * (via `human_create_session({ personality })`) and runtime changes
   * (via `human_set_personality`) take precedence.
   */
  readonly personality: PersonalityConfig;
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
   * Directory recordings, screenshots, and PDFs land in. Defaults to the
   * MCP server's working directory at startup time (which clients usually
   * set to the user's home or workspace dir). Tools that produce files
   * accept a basename only — they never honor absolute paths.
   */
  readonly outputDir: string;
  /**
   * Directory `human_upload` reads files from. Defaults to the MCP server's
   * working directory at startup. Like the output tools, `human_upload`
   * accepts a basename only — `../`, subdirectories, and absolute paths are
   * rejected — so a prompt-injected filename can't read (and exfiltrate to a
   * web form) files outside this directory. Set `HUMANJS_UPLOAD_DIR` to the
   * folder your upload fixtures live in.
   */
  readonly uploadDir: string;
  /**
   * Default viewport for new sessions. Per-session overrides (via
   * `human_create_session`) and runtime resizes (via `human_set_viewport`)
   * take precedence. Defaults to 1440×900 — a comfortable desktop size
   * that fits any screen in headed mode; bump to `1920x1080` for crisper
   * recordings.
   */
  readonly viewport: { readonly width: number; readonly height: number };
  /**
   * Whether to auto-download the browser binary on first launch if it's
   * missing (the binary can't ship via npm). Defaults to `true` so
   * `npx -y @humanjs/mcp` works with zero manual setup. Set
   * `HUMANJS_AUTO_INSTALL=false` in locked-down environments where the
   * server shouldn't trigger a download — the first action then errors with
   * the manual `npx playwright install <engine>` instruction instead.
   */
  readonly autoInstall: boolean;
  /**
   * Which browser engine to launch. Defaults to `'chromium'`; set
   * `HUMANJS_BROWSER=firefox` for Playwright's Firefox build, or
   * `HUMANJS_BROWSER=camoufox` for the Camoufox build. `HUMANJS_CHANNEL`
   * and `HUMANJS_CDP_URL` are Chromium-only, so both are rejected with the
   * Firefox-based engines.
   */
  readonly engine: BrowserEngine;
  /**
   * How the browser is obtained, resolved from the browser-mode env vars.
   * A discriminated union so each variant carries exactly the data it needs
   * (no optional-everywhere / casts at the use sites):
   *
   * - `cdp` — attach to an already-running browser over CDP (`HUMANJS_CDP_URL`).
   *   Uses its existing context. Single-session; never closed on shutdown.
   * - `persistent` — launch with a persistent profile dir
   *   (`HUMANJS_USER_DATA_DIR`, or an auto dir when `HUMANJS_PERSIST=true`)
   *   so logins survive across runs. Single-session.
   * - `ephemeral` (default) — a fresh throwaway profile each run, with
   *   isolated multi-session support.
   */
  readonly browser: BrowserConfig;
  /**
   * Playwright browser channel — e.g. `'chrome'`, `'msedge'`. Launches that
   * installed browser's binary instead of bundled Chromium. Chromium-only;
   * rejected when `HUMANJS_BROWSER=firefox`. NOTE: this alone does NOT reuse
   * your existing profile/logins — it's a fresh profile unless combined with
   * a persistent dir or CDP attach.
   */
  readonly channel: string | undefined;
  /**
   * Upstream proxy every page goes through (`HUMANJS_PROXY`), e.g. a static
   * ISP proxy for a fixed exit IP. With Camoufox, timezone, locale,
   * geolocation and WebRTC are matched to the proxy's exit IP. Not
   * available with CDP attach: the attached browser keeps its own network.
   */
  readonly proxy?: ProxyConfig;
}

/** Proxy settings in the shape Playwright's `launch({ proxy })` takes. */
export interface ProxyConfig {
  readonly server: string;
  readonly username?: string;
  readonly password?: string;
}

/** How the browser is obtained — see {@link McpEnv.browser}. */
export type BrowserConfig =
  | { readonly mode: 'ephemeral' }
  | { readonly mode: 'persistent'; readonly userDataDir: string }
  | { readonly mode: 'cdp'; readonly cdpUrl: string };

/**
 * Reads environment variables once and freezes the result. Call from the
 * bin entry before constructing the server so any parse errors surface
 * immediately (and on stderr, where MCP clients can show them).
 */
export function readEnv(): McpEnv {
  const engine = parseEngine(process.env.HUMANJS_BROWSER);
  const browser = resolveBrowserConfig();
  const channel = process.env.HUMANJS_CHANNEL?.trim() || undefined;
  assertEngineCompatibility(engine, browser, channel);
  const proxy = parseProxy(process.env.HUMANJS_PROXY, process.env.HUMANJS_PROXY_PASSWORD_FILE);
  if (proxy && browser.mode === 'cdp') {
    throw new Error(
      'HUMANJS_PROXY cannot be combined with HUMANJS_CDP_URL: an attached browser keeps its own network settings. ' +
        'Start that browser with --proxy-server instead, or unset HUMANJS_CDP_URL.',
    );
  }
  return {
    personality: parsePersonality(process.env.HUMANJS_PERSONALITY),
    speed: parseSpeed(process.env.HUMANJS_SPEED),
    headless: parseBool(process.env.HUMANJS_HEADLESS, false),
    outputDir: process.env.HUMANJS_OUTPUT_DIR ?? process.cwd(),
    uploadDir: process.env.HUMANJS_UPLOAD_DIR ?? process.cwd(),
    viewport: parseViewport(process.env.HUMANJS_VIEWPORT),
    autoInstall: parseBool(process.env.HUMANJS_AUTO_INSTALL, true),
    engine,
    browser,
    channel,
    ...(proxy ? { proxy } : {}),
  };
}

const PROXY_SCHEMES = ['http:', 'https:', 'socks5:'];

/**
 * Parses `HUMANJS_PROXY` — `scheme://user:pass@host:port`, or a bare
 * `host:port` (taken as http). The password can instead come from
 * `HUMANJS_PROXY_PASSWORD_FILE`, so the secret stays out of the MCP client's
 * config file; the file wins when both are given. Errors never echo the
 * raw value, which may hold the password.
 */
function parseProxy(
  raw: string | undefined,
  passwordFile: string | undefined,
): ProxyConfig | undefined {
  const value = raw?.trim();
  if (!value) {
    if (passwordFile)
      throw new Error('HUMANJS_PROXY_PASSWORD_FILE is set but HUMANJS_PROXY is not.');
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value.includes('://') ? value : `http://${value}`);
  } catch {
    throw new Error(
      'HUMANJS_PROXY is not a valid proxy URL. Expected scheme://user:pass@host:port or host:port.',
    );
  }
  if (!PROXY_SCHEMES.includes(url.protocol)) {
    throw new Error(
      `HUMANJS_PROXY scheme "${url.protocol.slice(0, -1)}" is not supported. Use http, https or socks5.`,
    );
  }
  if (!url.port) {
    throw new Error('HUMANJS_PROXY needs a port, e.g. brd.superproxy.io:44445.');
  }
  let password = url.password ? decodeURIComponent(url.password) : undefined;
  if (passwordFile) {
    try {
      password = readFileSync(passwordFile, 'utf8').replace(/\r?\n$/, '');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`HUMANJS_PROXY_PASSWORD_FILE could not be read: ${message}`);
    }
    if (!password) throw new Error('HUMANJS_PROXY_PASSWORD_FILE is empty.');
  }
  const username = url.username ? decodeURIComponent(url.username) : undefined;
  return {
    server: `${url.protocol}//${url.hostname}:${url.port}`,
    ...(username ? { username } : {}),
    ...(password ? { password } : {}),
  };
}

/** Default persistent profile dir when `HUMANJS_PERSIST=true` without an explicit path. */
export const DEFAULT_PERSIST_DIR = join(homedir(), '.humanjs', 'profile');

/**
 * Resolves the browser-config precedence: CDP wins (you explicitly pointed at
 * a running browser), then a persistent profile (explicit dir or the
 * `HUMANJS_PERSIST` auto-dir), else ephemeral.
 */
function resolveBrowserConfig(): BrowserConfig {
  const cdpUrl = process.env.HUMANJS_CDP_URL?.trim() || undefined;
  if (cdpUrl) return { mode: 'cdp', cdpUrl };
  const explicitDir = process.env.HUMANJS_USER_DATA_DIR?.trim() || undefined;
  if (explicitDir) return { mode: 'persistent', userDataDir: explicitDir };
  if (parseBool(process.env.HUMANJS_PERSIST, false)) {
    return { mode: 'persistent', userDataDir: DEFAULT_PERSIST_DIR };
  }
  return { mode: 'ephemeral' };
}

function parseEngine(raw: string | undefined): BrowserEngine {
  if (!raw) return 'chromium';
  const lower = raw.toLowerCase() as BrowserEngine;
  if (VALID_ENGINES.includes(lower)) return lower;
  throw new Error(
    `HUMANJS_BROWSER="${raw}" is not supported. Expected one of: ${VALID_ENGINES.join(', ')}.`,
  );
}

/**
 * Rejects engine/option combinations Playwright can't honor, failing at
 * startup with an actionable message rather than at the first action with a
 * cryptic one. CDP attach and channels are Chromium-only APIs.
 */
function assertEngineCompatibility(
  engine: BrowserEngine,
  browser: BrowserConfig,
  channel: string | undefined,
): void {
  if (engine !== 'chromium' && channel) {
    throw new Error(
      `HUMANJS_CHANNEL="${channel}" only applies to Chromium, but HUMANJS_BROWSER is "${engine}". ` +
        'Unset HUMANJS_CHANNEL or set HUMANJS_BROWSER=chromium.',
    );
  }
  if (engine !== 'chromium' && browser.mode === 'cdp') {
    throw new Error(
      `HUMANJS_CDP_URL (${browser.cdpUrl}) requires Chromium — CDP attach isn't supported for ${engine}. ` +
        'Unset HUMANJS_CDP_URL, or use HUMANJS_PERSIST=true / HUMANJS_USER_DATA_DIR to keep logins in Firefox.',
    );
  }
}

const FACETS = ['mouse', 'typing', 'reading', 'scroll', 'dwell'] as const;

/**
 * `HUMANJS_PERSONALITY` is a preset name, or a JSON personality extension
 * for anything the presets don't cover — e.g. a sloppy typist who leaves
 * some typos in: `{"extends":"distracted","typing":{"typoCorrectionProbability":0.5}}`.
 */
function parsePersonality(raw: string | undefined): PersonalityConfig {
  if (!raw) return 'careful';
  if (raw.trim().startsWith('{')) return parsePersonalityJson(raw);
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

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  const lower = raw.toLowerCase();
  if (lower === 'true' || lower === '1' || lower === 'yes') return true;
  if (lower === 'false' || lower === '0' || lower === 'no') return false;
  throw new Error(`Expected a boolean ("true"/"false"), got "${raw}".`);
}

function parseViewport(raw: string | undefined): { width: number; height: number } {
  if (!raw) return { width: 1440, height: 900 };
  const match = /^\s*(\d+)\s*[x×]\s*(\d+)\s*$/i.exec(raw);
  if (!match) {
    throw new Error(
      `HUMANJS_VIEWPORT="${raw}" is invalid. Expected "WIDTHxHEIGHT", e.g. "1920x1080".`,
    );
  }
  return { width: Number(match[1]), height: Number(match[2]) };
}

/**
 * Parses and checks a JSON personality extension. Field names are checked
 * against the base preset so a misspelt key fails at startup instead of
 * being silently ignored, and every value must keep the preset's type.
 */
function parsePersonalityJson(raw: string): PersonalityExtension {
  const fail = (why: string): never => {
    throw new Error(`HUMANJS_PERSONALITY JSON is invalid: ${why}`);
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return fail('expected an object like {"extends":"distracted","typing":{...}}.');
  }
  const obj = parsed as Record<string, unknown>;
  const base = obj.extends;
  if (typeof base !== 'string' || !VALID_PRESETS.includes(base as PresetName)) {
    return fail(`"extends" must be one of: ${VALID_PRESETS.join(', ')}.`);
  }
  const preset = resolvePersonality(base as PresetName);
  for (const [key, value] of Object.entries(obj)) {
    if (key === 'extends') continue;
    if (key === 'name') {
      if (typeof value !== 'string') fail('"name" must be a string.');
      continue;
    }
    if (key === 'speed') {
      if (typeof value !== 'number' || !(value > 0)) fail('"speed" must be a positive number.');
      continue;
    }
    if (!(FACETS as readonly string[]).includes(key)) {
      fail(`unknown key "${key}". Expected name, speed, ${FACETS.join(', ')}.`);
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      fail(`"${key}" must be an object.`);
    }
    const defaults = preset[key as (typeof FACETS)[number]] as unknown as Record<string, unknown>;
    for (const [field, v] of Object.entries(value as Record<string, unknown>)) {
      if (!(field in defaults)) {
        fail(`unknown field "${key}.${field}". Known: ${Object.keys(defaults).join(', ')}.`);
      }
      if (typeof v !== typeof defaults[field]) {
        fail(`"${key}.${field}" must be a ${typeof defaults[field]}.`);
      }
      if (/Probability$/.test(field) && ((v as number) < 0 || (v as number) > 1)) {
        fail(`"${key}.${field}" must be between 0 and 1.`);
      }
    }
  }
  // Label it so session listings don't pass it off as the plain preset.
  return {
    ...obj,
    name: (obj.name as string | undefined) ?? `custom (${base})`,
  } as PersonalityExtension;
}
