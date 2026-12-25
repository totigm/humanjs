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
  type MyBrowserName,
  openInMyBrowser,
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
   * the default and persistent (`userDataDir`) modes. With `cdpUrl` or
   * `myBrowser` the window keeps its own size.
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
   * Record in a window of **a browser you launched yourself** with
   * `--remote-debugging-port` (e.g. `"http://localhost:9222"`), with the logins
   * it has. The window is HumanJS's own and is closed at the end; your tabs and
   * the browser are left alone. Needs Playwright 1.61 or later. Takes
   * precedence over `myBrowser` and `userDataDir`.
   *
   * `launch` / `headless` / `channel` / `viewport` / `context` don't apply: the
   * browser is already running, and the video has the size of the window.
   * `quality` still decides the encoding.
   */
  readonly cdpUrl?: string;
  /**
   * Record in a window of **the browser you already have open**, with your
   * logins and extensions: `true`, or its name when several are open
   * (`'chrome'`, `'dia'`, …). **The callback acts with your accounts there**,
   * and the recording shows what is on the pages. Whoever connects can reach
   * your whole profile, and not only one site. Off by default.
   *
   * It works as `cdpUrl` does, with the same options left out. See
   * `openInMyBrowser` in `@humanjs/playwright` for what you do to let HumanJS
   * connect. Needs Chrome 144 or later, or a browser made from it, and
   * Playwright 1.61 or later. Takes precedence over `userDataDir`.
   */
  readonly myBrowser?: boolean | MyBrowserName;
  /**
   * Playwright browser channel — e.g. `'chrome'`, `'msedge'`. Launches that
   * installed browser's binary instead of bundled Chromium (applies to the
   * default and `userDataDir` modes). NOTE: a channel alone does NOT reuse
   * your existing profile — use `myBrowser`, `cdpUrl` or `userDataDir` for
   * logins.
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
 * One-call session recording. Launches a browser (or uses one that is open),
 * opens a page, creates a humanized session, runs `fn`, and returns a
 * {@link Recording} you can export to video, JSON timeline, or read in-memory.
 *
 * Browser source (default → ephemeral fresh profile):
 * - `userDataDir` — a persistent profile that keeps logins across runs.
 * - `myBrowser` — a window in the browser you have open, with your logins.
 * - `cdpUrl` — a window in a browser you launched yourself with a debugging port.
 *
 * With the last two, `record()` closes its window at the end and disconnects.
 * The browser stays open. A script stopped with Ctrl-C leaves the window there.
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
    myBrowser,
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
    myBrowser,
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
    // saw to it above (or did not, for `cursor: false`), which also covers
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
  readonly myBrowser?: boolean | MyBrowserName;
  readonly userDataDir?: string;
  readonly channel?: string;
  readonly headless: boolean;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly launch?: LaunchOptions;
  readonly context?: BrowserContextOptions;
  readonly cursor?: boolean | InstallMouseHelperOptions;
}

/**
 * Resolves the browser source — `cdpUrl` > `myBrowser` > persistent profile >
 * ephemeral — and returns the page to drive plus a `dispose` that tears down
 * only what we created. In a browser that was already open that is our window
 * and the connection.
 *
 * When opening the page fails halfway, whatever was already open is disposed
 * of here: the caller never got a handle to do it with.
 */
async function acquireRecordingContext(
  opts: AcquireOptions,
): Promise<{ page: Page; dispose: () => Promise<void> }> {
  if (opts.cdpUrl || opts.myBrowser) {
    const window = await openInMyBrowser({
      cdpUrl: opts.cdpUrl || undefined,
      browser: typeof opts.myBrowser === 'string' ? opts.myBrowser : undefined,
      cursor: opts.cursor,
    });
    return disposingOnFailure(async () => window.page, window.close);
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
  // The recording is not worth failing over how closing went. A browser that is
  // already gone has nothing to close. One that was open before us and hangs is
  // waited for some ten seconds, and our window may stay open in it.
  const dispose = (): Promise<void> => close().catch(() => undefined);
  try {
    return { page: await open(), dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
