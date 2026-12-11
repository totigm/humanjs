/**
 * Browser session management for `@humanjs/mcp`.
 *
 * One `Browser` process backs the whole MCP server. Each named session
 * gets its own `BrowserContext` + `Page` + `Human` instance so sessions
 * are isolated (cookies, storage, viewport) without paying the cost of
 * a separate browser per session.
 *
 * The default session (`'default'`) is created lazily on first tool call
 * — clients that don't care about multi-session never see session IDs in
 * their tool args. Explicit sessions land via `human_create_session`.
 */

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import type { PersonalityConfig, PresetName } from '@humanjs/core';
import {
  createHuman,
  type Human,
  installMouseHelper,
  type Recording,
  type RecordingQuality,
  type Speed,
} from '@humanjs/playwright';
import { type Browser, type BrowserContext, chromium, firefox, type Page } from 'playwright';
import { hostCamoufoxOs, loadOrCreateIdentity } from './camoufox-identity';
import {
  type BrowserConfig,
  type BrowserEngine,
  DEFAULT_PERSIST_DIR,
  type McpEnv,
  type ProxyConfig,
} from './env';
import { attachObservers, type SessionObservers } from './observability';

export const DEFAULT_SESSION_ID = 'default';

/** Public-facing view of a session. */
export interface SessionInfo {
  readonly id: string;
  /** The personality's name — a preset, or a custom label from HUMANJS_PERSONALITY. */
  readonly personality: string;
  readonly speed: Speed;
  readonly createdAt: number;
}

/** Options accepted by {@link SessionManager.create}. */
export interface CreateSessionOptions {
  readonly personality?: PresetName;
  readonly speed?: Speed;
  readonly viewport?: { readonly width: number; readonly height: number };
}

/** Options accepted by {@link SessionManager.startRecording}. */
export interface StartRecordingOptions {
  readonly name?: string;
  readonly video?: boolean;
  readonly quality?: RecordingQuality;
}

/**
 * Open-recording state held on a session. `human.record(fn)` is
 * callback-based, but MCP actions arrive as independent tool calls — so we
 * keep the callback alive by having it await `stop()`'s signal. Capture
 * (frames + timeline) runs the whole time; `done` resolves with the
 * finished `Recording` once `stop()` fires.
 */
interface RecordingState {
  readonly name: string;
  readonly startedAt: number;
  /** Whether video frames are being captured (false = timeline-only). */
  readonly video: boolean;
  readonly stop: () => void;
  readonly done: Promise<Recording>;
}

type BrowserMode = 'cdp' | 'persistent' | 'ephemeral';

interface InternalSession {
  readonly id: string;
  readonly context: BrowserContext;
  readonly page: Page;
  human: Human;
  personality: string;
  speed: Speed;
  /** The browser mode this session was created under (drives cleanup). */
  readonly mode: BrowserMode;
  recording: RecordingState | null;
  /** Console + network buffers, filled by page listeners from creation on. */
  readonly observers: SessionObservers;
  readonly createdAt: number;
}

/** Read-only snapshot of how the browser is (or will be) obtained. */
export interface BrowserInfo {
  readonly mode: BrowserMode;
  /** Which Playwright engine backs the browser (`HUMANJS_BROWSER`). */
  readonly engine: BrowserEngine;
  readonly userDataDir: string | null;
  readonly cdpUrl: string | null;
  readonly channel: string | null;
  /** Proxy server (no credentials), or null when going direct. */
  readonly proxy: string | null;
  /** True when a persistence toggle is set but a restart is needed to apply it. */
  readonly persistPendingRestart: boolean;
  readonly browserRunning: boolean;
}

/**
 * Manages the shared browser process plus the registry of named sessions.
 * Construct once at server startup; pass the same instance to every tool
 * registration so tools can resolve sessions consistently.
 */
export class SessionManager {
  /** Backing browser for `ephemeral` and `cdp` modes. */
  private browser: Browser | null = null;
  /** Backing context for `persistent` mode (launchPersistentContext returns a context, no Browser). */
  private persistentContext: BrowserContext | null = null;
  /** True when `browser` was obtained via connectOverCDP — must NOT be closed on teardown. */
  private cdpConnected = false;
  /** Runtime persistence toggle (from human_enable_persistence); overrides env mode on next launch. */
  private persistOverride: { userDataDir: string } | null = null;
  private readonly sessions = new Map<string, InternalSession>();
  /**
   * Contexts that have emitted `close` — the user closed the window, the
   * browser crashed, or something outside HumanJS tore it down. Sessions
   * on these contexts are dead and get replaced on the next lookup.
   */
  private readonly closedContexts = new WeakSet<BrowserContext>();
  /** Contexts already carrying a `close` listener (CDP reuses one across sessions). */
  private readonly watchedContexts = new WeakSet<BrowserContext>();
  private readonly env: McpEnv;

  constructor(env: McpEnv) {
    this.env = env;
  }

  /** Effective browser config, honoring the runtime persistence override. */
  private effectiveConfig(): BrowserConfig {
    if (this.persistOverride) {
      return { mode: 'persistent', userDataDir: this.persistOverride.userDataDir };
    }
    return this.env.browser;
  }

  /**
   * Resolves the session named by `id`, creating the default session
   * lazily if `id` is omitted or `'default'` and the session doesn't
   * exist yet. Throws if an explicit non-default session ID hasn't been
   * created — that case is a caller bug, not a missing-default UX
   * problem, and a clear error helps the AI agent recover.
   */
  async get(id: string = DEFAULT_SESSION_ID): Promise<InternalSession> {
    const lost = await this.pruneDeadSessions();
    const existing = this.sessions.get(id);
    if (existing) return existing;
    if (id === DEFAULT_SESSION_ID) return this.create(DEFAULT_SESSION_ID, {});
    if (lost.includes(id)) {
      throw new Error(
        `Session "${id}" was lost because its browser window was closed. Recreate it with human_create_session, or omit the session argument to use the default session.`,
      );
    }
    throw new Error(
      `Session "${id}" does not exist. Use human_create_session to create it first, or omit the session argument to use the default session.`,
    );
  }

  /**
   * Creates a new named session. Throws if the ID is already in use —
   * the caller (an AI agent) should close the old one first if they
   * want to recreate.
   */
  async create(id: string, options: CreateSessionOptions): Promise<InternalSession> {
    await this.pruneDeadSessions();
    if (this.sessions.has(id)) {
      throw new Error(
        `Session "${id}" already exists. Close it first with human_close_session if you want to recreate it.`,
      );
    }

    const config = this.effectiveConfig();
    if (config.mode !== 'ephemeral' && id !== DEFAULT_SESSION_ID) {
      throw new Error(
        `In ${config.mode} mode HumanJS drives a single shared browser, so named/parallel sessions aren't available. Omit the session argument to use the default session.`,
      );
    }

    const viewport = options.viewport ?? this.env.viewport;
    const { context, page } = await this.acquireContext(config, viewport);
    const personality = options.personality ?? this.env.personality;
    const speed = options.speed ?? this.env.speed;
    const human = await createHuman(page, { personality, speed });
    // Attached before the session is handed out so the very first navigation
    // a caller makes is already being observed — a console error thrown on
    // the first page load is exactly the kind worth catching.
    const observers = attachObservers(page);

    const session: InternalSession = {
      id,
      context,
      page,
      human,
      personality: human.personality.name,
      speed,
      mode: config.mode,
      recording: null,
      observers,
      createdAt: Date.now(),
    };
    this.sessions.set(id, session);
    return session;
  }

  /**
   * True when the session can no longer drive its page: the tab or window
   * was closed, or its context went away with the browser. Playwright
   * marks pages closed when the browser disconnects, so a crash or a
   * user quitting the browser lands here too.
   */
  private isDead(session: InternalSession): boolean {
    return session.page.isClosed() || this.closedContexts.has(session.context);
  }

  /**
   * Drops every session whose page or context is gone, so the next lookup
   * relaunches instead of failing every call with "Target page, context or
   * browser has been closed" until someone calls human_restart_browser.
   * Returns the IDs that were dropped.
   */
  private async pruneDeadSessions(): Promise<string[]> {
    const lost: string[] = [];
    for (const session of [...this.sessions.values()]) {
      if (!this.isDead(session)) continue;
      lost.push(session.id);
      session.observers.detach();
      // An open recording can't be finalized against a dead page: drop it.
      // Its frames stay in the OS temp dir, as on a hard crash.
      session.recording = null;
      this.sessions.delete(session.id);
      // In ephemeral mode the context is ours; if only the tab was closed it
      // is still open and would leak. Best-effort — it may already be gone.
      if (session.mode === 'ephemeral' && !this.closedContexts.has(session.context)) {
        await session.context.close().catch(() => undefined);
      }
    }
    return lost;
  }

  /** Watches a context so {@link isDead} learns when it closes. */
  private watchContext(context: BrowserContext): void {
    if (this.watchedContexts.has(context)) return;
    this.watchedContexts.add(context);
    context.on('close', () => {
      this.closedContexts.add(context);
      if (this.persistentContext === context) this.persistentContext = null;
    });
  }

  /** Watches a browser so a crashed or quit browser is relaunched on next use. */
  private watchBrowser(browser: Browser): Browser {
    browser.on('disconnected', () => {
      if (this.browser !== browser) return;
      this.browser = null;
      this.cdpConnected = false;
    });
    return browser;
  }

  /**
   * Obtains a `{ context, page }` for the given mode:
   *
   * - `cdp` — reuse the attached browser's existing context + page (the
   *   user's real session); only make a new one if there's none.
   * - `persistent` — the single persistent context; reuse its page.
   * - `ephemeral` — a fresh isolated context + page per session.
   *
   * The visible cursor overlay is installed on the context in every mode.
   */
  private async acquireContext(
    config: BrowserConfig,
    viewport: { width: number; height: number },
  ): Promise<{ context: BrowserContext; page: Page }> {
    if (config.mode === 'cdp') {
      const browser = await this.ensureCdpBrowser(config.cdpUrl);
      const context = browser.contexts()[0] ?? (await browser.newContext());
      this.watchContext(context);
      await installMouseHelper(context);
      const page = context.pages()[0] ?? (await context.newPage());
      return { context, page };
    }
    if (config.mode === 'persistent') {
      const context = await this.ensurePersistentContext(config.userDataDir, viewport);
      const page = context.pages()[0] ?? (await context.newPage());
      return { context, page };
    }
    const browser = await this.ensureEphemeralBrowser();
    const context = await browser.newContext({ viewport });
    this.watchContext(context);
    // Install the visible cursor overlay before any page exists so every
    // page (including ones opened later by navigation) shows the cursor.
    await installMouseHelper(context);
    const page = await context.newPage();
    return { context, page };
  }

  /**
   * Starts a recording on a session. Holds `human.record()` open across
   * tool calls by awaiting an internal stop-signal — capture (frames +
   * action timeline) runs until {@link stopRecording} fires it.
   */
  async startRecording(id: string | undefined, options: StartRecordingOptions): Promise<void> {
    const session = await this.get(id);
    if (session.recording) {
      throw new Error(
        `Session "${session.id}" is already recording. Stop it first with human_stop_recording.`,
      );
    }
    let stop!: () => void;
    const signal = new Promise<void>((resolve) => {
      stop = resolve;
    });
    const video = options.video ?? true;
    const done = session.human.record(
      { name: options.name, video, quality: options.quality ?? 'high' },
      () => signal,
    );
    session.recording = {
      name: options.name ?? 'recording',
      startedAt: Date.now(),
      video,
      stop,
      done,
    };
  }

  /**
   * Stops the active recording, returns the finished {@link Recording} for
   * export, and recreates the session's `Human` so it can record again
   * (`human.record()` is single-use per instance; page/context/cookies are
   * preserved).
   */
  async stopRecording(id?: string): Promise<Recording> {
    const session = await this.get(id);
    const rec = session.recording;
    if (!rec) {
      throw new Error(
        `Session "${session.id}" is not recording. Start one with human_start_recording first.`,
      );
    }
    rec.stop();
    const recording = await rec.done;
    session.recording = null;
    session.human = await createHuman(session.page, {
      // The resolved profile, not the name: keeps a blend or custom JSON.
      personality: session.human.personality,
      speed: session.speed,
    });
    return recording;
  }

  /**
   * Replaces the `Human` instance on an existing session with one bound
   * to a new personality. Browser context, page, cookies, and scroll
   * position are preserved — only the humanization profile changes.
   */
  async setPersonality(
    id: string = DEFAULT_SESSION_ID,
    personality: PersonalityConfig,
  ): Promise<SessionInfo> {
    const session = await this.get(id);
    assertNotRecording(session, 'change personality');
    session.human = await createHuman(session.page, { personality, speed: session.speed });
    // `personality` on InternalSession is the display label; the profile
    // itself lives on `human.personality`.
    session.personality = session.human.personality.name;
    return toSessionInfo(session);
  }

  /**
   * Changes the humanization pace for a session at runtime. Recreates the
   * `Human` (speed is fixed at creation); browser context, page, cookies,
   * and scroll position are preserved.
   */
  async setSpeed(id: string = DEFAULT_SESSION_ID, speed: Speed): Promise<SessionInfo> {
    const session = await this.get(id);
    assertNotRecording(session, 'change speed');
    session.speed = speed;
    session.human = await createHuman(session.page, {
      // The resolved profile, not the name: keeps a blend or custom JSON.
      personality: session.human.personality,
      speed,
    });
    return toSessionInfo(session);
  }

  /** Lists all currently-open sessions, including the default if active. */
  list(): SessionInfo[] {
    return [...this.sessions.values()].map(toSessionInfo);
  }

  /** Closes a single session and frees its browser context. */
  async close(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) return;
    // Unsubscribe the page listeners first, before anything that can
    // await. In `cdp` mode the teardown below deliberately leaves the
    // page open (it is the user's browser), so nothing else would ever
    // remove them, and the buffers they feed become unreachable garbage
    // that still grows.
    session.observers.detach();
    // Graceful finalize: if a recording is open, stop and save it to a
    // default-named file so an in-progress clip isn't silently dropped on
    // disconnect. Best-effort — on a hard crash this never runs, and the
    // captured frames are left in the OS temp dir (swept by the recorder's
    // own exit handler / OS tmp cleanup).
    if (session.recording) {
      const rec = session.recording;
      session.recording = null;
      try {
        rec.stop();
        const recording = await rec.done;
        // Save video when frames were captured, else the JSON timeline —
        // toVideo() would throw on a timeline-only recording, losing it.
        // basename() keeps the AI-supplied name from escaping outputDir,
        // matching the policy resolveOutputPath enforces elsewhere.
        const ext = rec.video ? '.mp4' : '.json';
        const path = join(this.env.outputDir, basename(`${rec.name}-${rec.startedAt}${ext}`));
        if (rec.video) await recording.toVideo(path);
        else await recording.toTimeline(path);
      } catch {
        // Nothing more we can do during teardown; don't block the close.
      }
    }
    this.sessions.delete(id);
    // Mode-aware teardown. Ephemeral contexts are ours to close. The
    // persistent context owns its browser, so closing it shuts that down.
    // In CDP mode we attached to the user's running browser — never close
    // their context or browser; just drop our reference on closeAll.
    if (session.mode === 'ephemeral') {
      await session.context.close();
    } else if (session.mode === 'persistent') {
      await this.persistentContext?.close();
      this.persistentContext = null;
    }
  }

  /**
   * Tears down every session and the backing browser. Called from the bin
   * entry's shutdown handlers (SIGINT / SIGTERM) so we don't leak chrome
   * processes — and by {@link restartBrowser}. A CDP-attached browser is
   * never closed (it's the user's), only disconnected by dropping the ref.
   */
  async closeAll(): Promise<void> {
    // Dead sessions first: their pages can't be finalized or closed normally.
    await this.pruneDeadSessions();
    for (const id of [...this.sessions.keys()]) {
      await this.close(id);
    }
    if (this.browser && !this.cdpConnected) {
      await this.browser.close();
    }
    this.browser = null;
    this.cdpConnected = false;
    this.persistentContext = null;
  }

  /**
   * Tears the browser down so the next action relaunches it in the current
   * (possibly newly-toggled) mode. Backs `human_restart_browser` — the way
   * to apply a persistence change without restarting the whole MCP server.
   * Discards open pages/tabs.
   */
  async restartBrowser(): Promise<void> {
    await this.closeAll();
  }

  /**
   * Turns on a persistent profile for subsequent browser starts (backs
   * `human_enable_persistence`). Takes effect on the next browser launch —
   * call {@link restartBrowser} to apply it to an already-running browser.
   */
  setPersistOverride(userDataDir?: string): void {
    this.persistOverride = { userDataDir: userDataDir ?? DEFAULT_PERSIST_DIR };
  }

  /** Read-only snapshot of the browser configuration (backs `human_browser_info`). */
  browserInfo(): BrowserInfo {
    const config = this.effectiveConfig();
    const running = this.browserRunning();
    return {
      mode: config.mode,
      engine: this.env.engine,
      userDataDir: config.mode === 'persistent' ? config.userDataDir : null,
      cdpUrl: config.mode === 'cdp' ? config.cdpUrl : null,
      channel: this.env.channel ?? null,
      proxy: this.env.proxy?.server ?? null,
      // A toggle is "pending restart" only when a browser is already up:
      // before any browser exists, the new mode just applies on next start.
      persistPendingRestart: this.persistOverride !== null && running,
      browserRunning: running,
    };
  }

  private browserRunning(): boolean {
    return this.browser !== null || this.persistentContext !== null;
  }

  /** The Playwright engine module for the configured `HUMANJS_BROWSER`. */
  private browserType(): typeof chromium | typeof firefox {
    return this.env.engine === 'firefox' ? firefox : chromium;
  }

  /**
   * Launch options shared by the ephemeral and persistent paths. `channel`
   * is Chromium-only and `readEnv` already rejects the Firefox+channel
   * combination, but the guard keeps the option out of the call entirely.
   */
  private launchOptions(): {
    headless: boolean;
    channel: string | undefined;
    proxy: ProxyConfig | undefined;
  } {
    return {
      headless: this.env.headless,
      channel: this.env.engine === 'chromium' ? this.env.channel : undefined,
      proxy: this.env.proxy,
    };
  }

  /**
   * Camoufox's proxy options. `geoip: true` looks up the proxy's exit IP and
   * matches timezone, locale, geolocation and the WebRTC IP to it — a US
   * west-coast IP with a New York timezone is exactly the mismatch a proxy
   * would otherwise create. The GeoIP database downloads on first use.
   */
  private camoufoxProxyOptions(): { proxy?: ProxyConfig; geoip?: true } {
    return this.env.proxy ? { proxy: this.env.proxy, geoip: true } : {};
  }

  private async ensureEphemeralBrowser(): Promise<Browser> {
    if (this.browser) return this.browser;
    this.browser = this.watchBrowser(
      await this.withBrowserInstall(() =>
        this.env.engine === 'camoufox'
          ? this.launchCamoufox()
          : this.browserType().launch(this.launchOptions()),
      ),
    );
    return this.browser;
  }

  /**
   * Launches the Camoufox build through its own launcher. Camoufox returns
   * a `Browser` from the `playwright-core` it pins (a different instance
   * from this package's `playwright`), so the value is cast rather than
   * assigned directly — HumanJS only drives the public Browser API
   * (`newContext`, `contexts`, `close`), which is identical.
   *
   * `humanize` stays off (Camoufox's default): input pacing belongs to
   * HumanJS here, and running both would double up the motion.
   */
  private async launchCamoufox(): Promise<Browser> {
    const { Camoufox } = await importCamoufox();
    const browser = await Camoufox({
      headless: this.env.headless,
      os: hostCamoufoxOs(),
      ...this.camoufoxProxyOptions(),
    });
    return browser as unknown as Browser;
  }

  private async ensureCdpBrowser(url: string): Promise<Browser> {
    if (this.browser) return this.browser;
    try {
      this.browser = this.watchBrowser(await chromium.connectOverCDP(url));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Could not attach to a browser at ${url} (HUMANJS_CDP_URL). Start your browser with ` +
          `--remote-debugging-port and a matching URL, then retry. (${message})`,
      );
    }
    this.cdpConnected = true;
    return this.browser;
  }

  private async ensurePersistentContext(
    userDataDir: string,
    viewport: { width: number; height: number },
  ): Promise<BrowserContext> {
    if (this.persistentContext) return this.persistentContext;
    this.persistentContext = await this.withBrowserInstall(() =>
      this.env.engine === 'camoufox'
        ? this.launchCamoufoxPersistent(userDataDir, viewport)
        : this.browserType().launchPersistentContext(userDataDir, {
            ...this.launchOptions(),
            viewport,
          }),
    );
    this.watchContext(this.persistentContext);
    await installMouseHelper(this.persistentContext);
    return this.persistentContext;
  }

  /** Camoufox persistent profile — mirrors the Playwright path above. */
  private async launchCamoufoxPersistent(
    userDataDir: string,
    viewport: { width: number; height: number },
  ): Promise<BrowserContext> {
    const { Camoufox } = await importCamoufox();
    // The profile keeps its cookies, so it must keep its device too: reuse the
    // identity saved with it instead of letting Camoufox draw a new one.
    const identity = await loadOrCreateIdentity(userDataDir, viewport);
    const context = await Camoufox({
      headless: this.env.headless,
      ...this.camoufoxProxyOptions(),
      os: identity.os,
      fingerprint: identity.fingerprint,
      locale: identity.locale,
      persistent_context: true,
      user_data_dir: userDataDir,
      viewport,
    });
    return context as unknown as BrowserContext;
  }

  /**
   * Runs a browser-launch thunk, auto-installing the binary once and retrying
   * if it's missing (the common first-run failure — binaries can't ship via
   * npm). Honors `HUMANJS_AUTO_INSTALL=false`. CDP attach doesn't need a
   * local binary, so it doesn't go through here.
   */
  private async withBrowserInstall<T>(launch: () => Promise<T>): Promise<T> {
    if (this.env.engine === 'camoufox') {
      try {
        return await launch();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(
          'Camoufox failed to launch. If the browser build is missing, run ' +
            '`npx camoufox fetch` once, then retry. ' +
            `(Original error: ${message})`,
        );
      }
    }
    const engine = this.env.engine;
    const label = ENGINE_LABELS[engine];
    try {
      return await launch();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/executable doesn't exist|playwright install/i.test(message)) throw error;

      if (!this.env.autoInstall) {
        throw new Error(
          `${label} isn't installed and HUMANJS_AUTO_INSTALL is off. Run ` +
            `\`npx playwright install ${engine}\` once, then retry.`,
        );
      }

      await installBrowser(engine);
      try {
        return await launch();
      } catch (retryError) {
        const retryMessage = retryError instanceof Error ? retryError.message : String(retryError);
        throw new Error(
          `Auto-install of ${label} ran but the browser still failed to launch. ` +
            `Try \`npx playwright install ${engine}\` manually. ` +
            `(Original error: ${retryMessage})`,
        );
      }
    }
  }
}

/** Human-readable engine names for errors and install logs. */
const ENGINE_LABELS: Record<BrowserEngine, string> = {
  chromium: 'Chromium',
  firefox: 'Firefox',
  camoufox: 'Camoufox',
};

/** Engines Playwright's own CLI can install (Camoufox has its own fetcher). */
type PlaywrightEngine = Exclude<BrowserEngine, 'camoufox'>;

/**
 * Loads the optional `camoufox` package on demand. It's declared as an
 * optional dependency, so a failed/skipped install must not surface as a
 * bare MODULE_NOT_FOUND the agent can't act on.
 */
async function importCamoufox(): Promise<typeof import('camoufox')> {
  try {
    return await import('camoufox');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      'HUMANJS_BROWSER=camoufox needs the `camoufox` package, which is an ' +
        'optional dependency of @humanjs/mcp. Reinstall the server (or run ' +
        '`npm install camoufox` next to it) and retry. ' +
        `(Original error: ${message})`,
    );
  }
}

/**
 * Downloads the browser binary for `engine` via Playwright's own CLI. Resolves
 * the CLI from the bundled `playwright` dependency (not a global `npx`, so
 * the version matches) and runs `<cli> install <engine>`.
 *
 * Child stdout/stderr are both routed to *our* stderr (fd 2) — never stdout,
 * which is reserved for the MCP JSON-RPC stream and would be corrupted by
 * the installer's progress output.
 */
async function installBrowser(engine: PlaywrightEngine): Promise<void> {
  const label = ENGINE_LABELS[engine];
  const size = engine === 'firefox' ? '~90MB' : '~150MB';
  process.stderr.write(
    `[humanjs-mcp] ${label} not found — installing once (${size}, may take a minute)…\n`,
  );
  const require = createRequire(import.meta.url);
  const pkgPath = require.resolve('playwright/package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { bin?: { playwright?: string } };
  const binRel = pkg.bin?.playwright;
  if (!binRel) {
    throw new Error(`Could not locate Playwright's CLI to install ${label}.`);
  }
  const cli = join(dirname(pkgPath), binRel);

  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'install', engine], {
      stdio: ['ignore', 2, 2],
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`playwright install exited with code ${code}.`));
    });
  });
  process.stderr.write(`[humanjs-mcp] ${label} installed.\n`);
}

function toSessionInfo(session: InternalSession): SessionInfo {
  return {
    id: session.id,
    personality: session.personality,
    speed: session.speed,
    createdAt: session.createdAt,
  };
}

/**
 * Guards operations that recreate the `Human` (personality / speed changes)
 * against an in-flight recording — the recording holds the *old* `Human`'s
 * `record()` call open, so swapping in a new instance would silently stop
 * capturing subsequent actions.
 */
function assertNotRecording(session: InternalSession, action: string): void {
  if (session.recording) {
    throw new Error(
      `Cannot ${action} while session "${session.id}" is recording. Stop the recording first with human_stop_recording.`,
    );
  }
}
