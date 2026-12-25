import {
  type BrowserContext,
  type BrowserContextOptions,
  type CreateHumanOptions,
  chromium,
  createHuman,
  type Human,
  type InstallMouseHelperOptions,
  installMouseHelper,
  type LaunchOptions,
  type Page,
  type Recording,
  type RecordingQuality,
  recordingNeedsFrames,
  resolveFfmpeg,
  resolveRecordingFormat,
} from '@humanjs/playwright';

interface QualityBrowserPreset {
  readonly viewport: { readonly width: number; readonly height: number };
}

const QUALITY_BROWSER_PRESETS: Record<RecordingQuality, QualityBrowserPreset> = {
  // 720p source — small files, fast encoding, good for iteration.
  fast: { viewport: { width: 1280, height: 720 } },
  // 1080p source — balanced default for tests and dashboards.
  standard: { viewport: { width: 1920, height: 1080 } },
  // 1080p source, visually-lossless encoding (slow preset + animation tune).
  // Recommended for marketing / portfolio output.
  high: { viewport: { width: 1920, height: 1080 } },
  // 1080p source, archival-quality encoding (very slow, low CRF).
  lossless: { viewport: { width: 1920, height: 1080 } },
};

/**
 * Options for {@link record}. Most fields are passed straight through to
 * Playwright's `chromium.launch()` and `browser.newContext()` so a one-call
 * recording can configure anything a full Playwright setup could.
 */
export interface RecordOptions extends CreateHumanOptions {
  /**
   * Output path. The extension picks the format: `.mp4` / `.webm` for video,
   * `.gif` for an animated GIF (palette-optimized, defaults to 15fps), `.json`
   * for the action timeline, `.spec.ts` / `.test.ts` for a Playwright test,
   * `.ts` for a HumanJS script. Anything else is refused before a browser is
   * opened.
   *
   * Frames are captured only for video and GIF. For the other formats, and
   * when this is omitted, the returned {@link Recording} has the timeline and
   * the exporters built from it, but no video.
   */
  readonly output?: string;
  /**
   * Optional label for the recording — becomes the title of a generated
   * `toPlaywright()` test. See `@humanjs/playwright`'s `HumanRecordOptions.name`.
   */
  readonly name?: string;
  /**
   * Quality preset. Picks both source viewport and ffmpeg encoding settings.
   * Defaults to `'high'` (visually-lossless 1080p).
   *
   * - `'fast'`: 720p, CRF 23, preset fast
   * - `'standard'`: 1080p, CRF 20, preset fast
   * - `'high'` (default): 1080p, CRF 18, preset slow, tune animation
   * - `'lossless'`: 1080p, CRF 12, preset veryslow, tune animation
   */
  readonly quality?: RecordingQuality;
  /**
   * Capture actual typed/pasted text into the timeline, so `toHumanJS()` /
   * `toPlaywright()` exports include the values. Defaults to `true`; fields
   * for passwords, one-time codes and card numbers are always masked. Set
   * `false` to record no input values (exports emit empty-string placeholders).
   * See `@humanjs/playwright`'s `HumanRecordOptions.captureInputs`.
   */
  readonly captureInputs?: boolean;
  /**
   * Optional URL to navigate to before the callback runs. The first step of the
   * timeline and of exported code; the video starts with the page loaded.
   */
  readonly url?: string;
  /**
   * Viewport dimensions. Overrides the quality preset's viewport. Applies to
   * the default and persistent (`userDataDir`) modes; ignored when attaching
   * over `cdpUrl`, where the real browser window's size wins (see `cdpUrl`).
   */
  readonly viewport?: { readonly width: number; readonly height: number };
  /** Run headless. Defaults to `false` so users can watch the recording happen. */
  readonly headless?: boolean;
  /** Forwarded to `chromium.launch()` (alongside `headless`). */
  readonly launch?: LaunchOptions;
  /** Forwarded to `browser.newContext()` (alongside `viewport`). */
  readonly context?: BrowserContextOptions;
  /**
   * Record in a **persistent profile** at this directory so logins and
   * cookies survive across runs — sign in once (in a headed run), and later
   * recordings start authenticated. Uses `launchPersistentContext` under the
   * hood (a single context); `headless`, `launch`, `channel`, and `viewport`
   * still apply. Starts empty the first time.
   */
  readonly userDataDir?: string;
  /**
   * Record by **attaching to a browser you already launched** over CDP (e.g.
   * `"http://localhost:9222"`). Reuses that browser's existing context — your
   * real logins, tabs, extensions. Start the browser yourself with
   * `--remote-debugging-port`. HumanJS never closes a browser it attached to;
   * it only borrows it. Takes precedence over `userDataDir`.
   *
   * `launch` / `headless` / `channel` / `viewport` don't apply here — you're
   * borrowing a window HumanJS doesn't own, so the browser's real window size
   * wins. Forcing a `viewport` would only *emulate* one and letterbox the
   * capture. For a fixed recording resolution, launch the browser yourself
   * with `--window-size=1920,1080`, or use the default / persistent modes.
   */
  readonly cdpUrl?: string;
  /**
   * Playwright browser channel — e.g. `'chrome'`, `'msedge'`. Launches that
   * installed browser's binary instead of bundled Chromium (applies to the
   * default and `userDataDir` modes). NOTE: a channel alone does NOT reuse
   * your existing profile — pair it with `userDataDir` (persistent) or
   * `cdpUrl` (attach) for real logins.
   */
  readonly channel?: string;
  /**
   * Install the HumanJS visible cursor overlay so recorded videos show
   * mouse motion — Playwright's synthetic mouse doesn't render a cursor
   * by itself, so without this the recording would look like text and
   * UI changing on their own.
   *
   * - `true` (default): install with default styling (HumanJS amber, 22px)
   * - `false`: don't install — the user will install their own, or the
   *   recording intentionally has no visible cursor
   * - {@link InstallMouseHelperOptions}: install with custom color / size /
   *   click-ripple / halo settings
   *
   * The helper is installed on the context via `addInitScript` + a
   * DOMContentLoaded listener, so it persists across `page.setContent()`
   * and navigation inside the callback.
   */
  readonly cursor?: boolean | InstallMouseHelperOptions;
}

/** The callback shape both overloads of {@link record} accept. */
export type RecordCallback = (human: Human, page: Page) => Promise<void>;

/**
 * One-call session recording. Launches (or attaches to) a browser, opens a
 * page, creates a humanized session, runs `fn`, and returns a
 * {@link Recording} you can export to video, JSON timeline, or read in-memory.
 *
 * Browser source (default → ephemeral fresh profile):
 * - `userDataDir` — a persistent profile that keeps logins across runs.
 * - `cdpUrl` — attach to a browser you launched yourself (real logins/tabs);
 *   never closed on finish, only disconnected from.
 *
 * If `options.output` is set, the recording is saved there (with
 * `Recording.save()`, so the extension picks the format) before `record()`
 * resolves. The returned Recording is still useful for additional exports via
 * `toVideo` / `toGif` / `toTimeline` (all repeatable). Frames are captured
 * only when `output` is a video or a GIF; otherwise there is no screenshot or
 * encoding overhead and only the timeline is recorded.
 *
 * @example
 * ```ts
 * // Video + timeline
 * const rec = await record({ output: 'demo.mp4' }, async (human) => {
 *   await human.click('#login');
 * });
 * await rec.toTimeline('demo.json');
 * console.log(rec.durationMs, rec.timeline.events.length);
 * ```
 *
 * @example
 * ```ts
 * // Stay signed in across runs (persistent profile)
 * await record({ output: 'dashboard.mp4', userDataDir: './.humanjs-profile' }, async (human) => {
 *   await human.goto('https://app.example.com/dashboard');
 * });
 * ```
 *
 * For multi-page flows or recording a slice of a larger session, use
 * `human.record()` from `@humanjs/playwright` directly.
 */
export function record(fn: RecordCallback): Promise<Recording>;
export function record(options: RecordOptions, fn: RecordCallback): Promise<Recording>;
export async function record(
  optionsOrFn: RecordCallback | RecordOptions,
  maybeFn?: RecordCallback,
): Promise<Recording> {
  const [options, fn] =
    typeof optionsOrFn === 'function'
      ? [{} as RecordOptions, optionsOrFn]
      : [optionsOrFn, maybeFn as RecordCallback];

  const {
    output,
    name,
    quality,
    captureInputs,
    url,
    viewport,
    headless,
    launch,
    context: contextOptions,
    userDataDir,
    cdpUrl,
    channel,
    cursor,
    ...createHumanOptions
  } = options;

  const resolvedQuality: RecordingQuality = quality ?? 'high';
  const browserPreset = QUALITY_BROWSER_PRESETS[resolvedQuality];
  const resolvedViewport = viewport ?? contextOptions?.viewport ?? browserPreset.viewport;

  // Everything that can already be known to go wrong with the export is
  // settled here, while it still costs nothing. Later it costs the take.
  const wantsCapture = output !== undefined && recordingNeedsFrames(resolveRecordingFormat(output));
  if (wantsCapture) await resolveFfmpeg();

  const { page, dispose } = await acquireRecordingContext({
    cdpUrl,
    userDataDir,
    channel,
    headless: headless ?? false,
    viewport: resolvedViewport,
    launch,
    context: contextOptions,
    cursor,
  });

  try {
    // The overlay is the context's business here: `acquireRecordingContext`
    // installed it above (or did not, for `cursor: false`), which also covers
    // popups and pages opened later. `createHuman` installs one of its own by
    // default, so it has to be told not to — otherwise it puts the cursor
    // back on the very page `cursor: false` asked to keep clean.
    const human = await createHuman(page, { ...createHumanOptions, cursor: false });

    // Capture runs only when the caller asked for a video or GIF — saves
    // the screenshot + disk-write overhead for everything else.
    const recording = await human.record(
      {
        name,
        video: wantsCapture,
        quality: resolvedQuality,
        captureInputs,
        ...(url ? { url } : {}),
      },
      () => fn(human, page),
    );

    if (output !== undefined) {
      try {
        await recording.save(output);
      } catch (error) {
        // The caller never receives this recording, so nobody else is left to
        // delete its frames.
        await recording.dispose().catch(() => undefined);
        throw error;
      }
    }

    return recording;
  } finally {
    await dispose();
  }
}

/** Internal options for {@link acquireRecordingContext}. */
interface AcquireOptions {
  readonly cdpUrl?: string;
  readonly userDataDir?: string;
  readonly channel?: string;
  readonly headless: boolean;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly launch?: LaunchOptions;
  readonly context?: BrowserContextOptions;
  readonly cursor?: boolean | InstallMouseHelperOptions;
}

/**
 * Resolves the browser source — CDP attach > persistent profile > ephemeral
 * — and returns the page to drive plus a `dispose` that tears down only what
 * we created. A CDP-attached browser is borrowed: `dispose` disconnects from
 * it and leaves its windows, tabs and logins as they are.
 *
 * When opening the page fails halfway, whatever was already open is disposed
 * of here: the caller never got a handle to do it with.
 */
async function acquireRecordingContext(
  opts: AcquireOptions,
): Promise<{ page: Page; dispose: () => Promise<void> }> {
  if (opts.cdpUrl) {
    const browser = await chromium.connectOverCDP(opts.cdpUrl);
    // For a browser that was connected to rather than launched, `close()`
    // drops the connection and nothing else. Without it the open socket keeps
    // the caller's process alive after the recording is done.
    return disposingOnFailure(
      async () => {
        // Reuse its existing context so we record their real session; only
        // make a fresh one if there's none.
        const context = browser.contexts()[0] ?? (await browser.newContext({ ...opts.context }));
        return openPage(context, opts.cursor);
      },
      async () => {
        // `cursor: false` put none in, so one that is there is somebody else's.
        const [context] = browser.contexts();
        if (context && opts.cursor !== false) await removeOverlay(context);
        await browser.close();
      },
    );
  }

  // Persistent profile — the context owns its browser, so closing it tears
  // everything down.
  if (opts.userDataDir) {
    const context = await chromium.launchPersistentContext(opts.userDataDir, {
      ...opts.launch,
      ...opts.context,
      channel: opts.channel ?? opts.launch?.channel,
      headless: opts.headless,
      viewport: opts.viewport,
    });
    return disposingOnFailure(
      () => openPage(context, opts.cursor),
      () => context.close(),
    );
  }

  // Ephemeral (default) — a fresh throwaway browser + context.
  const browser = await chromium.launch({
    ...opts.launch,
    channel: opts.channel ?? opts.launch?.channel,
    headless: opts.headless,
  });
  return disposingOnFailure(
    async () =>
      openPage(await browser.newContext({ ...opts.context, viewport: opts.viewport }), opts.cursor),
    async () => {
      // The context first: closing only the browser is a force-quit, and
      // loses what a context writes on the way out (`recordHar`, for one).
      for (const context of browser.contexts()) await context.close().catch(() => undefined);
      await browser.close();
    },
  );
}

/** Longest wait for the tabs of a borrowed browser, one of which may be stuck. */
const TIDY_UP_MS = 1000;

/**
 * Takes our cursor overlay out of a context that goes on without us. What puts
 * it into new pages ends with the connection, but not what is in one already.
 */
async function removeOverlay(context: BrowserContext): Promise<void> {
  const frames = context.pages().flatMap((page) => page.frames());
  const removed = frames.map((frame) =>
    frame
      .evaluate(
        "document.querySelectorAll('[data-humanjs-overlay], [data-humanjs-cursor], [data-humanjs-touch]').forEach((node) => node.remove())",
      )
      .catch(() => undefined),
  );
  let timer: NodeJS.Timeout | undefined;
  const longEnough = new Promise((resolve) => {
    timer = setTimeout(resolve, TIDY_UP_MS);
  });
  await Promise.race([Promise.all(removed), longEnough]);
  clearTimeout(timer);
}

/** The page to record in a context, with the cursor overlay already installed. */
async function openPage(
  context: BrowserContext,
  cursor: boolean | InstallMouseHelperOptions | undefined,
): Promise<Page> {
  if (cursor !== false) {
    await installMouseHelper(context, typeof cursor === 'object' ? cursor : undefined);
  }
  return context.pages()[0] ?? (await context.newPage());
}

/** Pairs a page with how to dispose of it, or disposes and rethrows if it never opens. */
async function disposingOnFailure(
  open: () => Promise<Page>,
  close: () => Promise<void>,
): Promise<{ page: Page; dispose: () => Promise<void> }> {
  // A browser that is already gone cannot be closed, and that is fine: gone
  // is what was wanted, and the recording is not worth failing over it.
  const dispose = (): Promise<void> => close().catch(() => undefined);
  try {
    return { page: await open(), dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
