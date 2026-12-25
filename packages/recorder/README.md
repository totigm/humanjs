# @humanjs/recorder

<p>
  <a href="https://www.npmjs.com/package/@humanjs/recorder"><img alt="npm" src="https://img.shields.io/npm/v/@humanjs/recorder"></a>
  <a href="https://www.npmjs.com/package/@humanjs/recorder"><img alt="downloads" src="https://img.shields.io/npm/dt/@humanjs/recorder"></a>
  <a href="https://github.com/totigm/humanjs"><img alt="GitHub" src="https://img.shields.io/badge/GitHub-totigm%2Fhumanjs-181717?logo=github"></a>
  <a href="https://github.com/totigm/humanjs/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/totigm/humanjs/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/totigm/humanjs/blob/main/LICENSE"><img alt="license" src="https://img.shields.io/npm/l/@humanjs/recorder"></a>
  <a href="https://humanjs.dev"><img alt="website" src="https://img.shields.io/badge/website-humanjs.dev-emerald"></a>
</p>

One-call session recording for [HumanJS](https://humanjs.dev) — turn a humanized Playwright session into an mp4, an animated GIF, a structured JSON timeline, or any combination.

## Install

```bash
pnpm add @humanjs/recorder @humanjs/playwright playwright
```

ffmpeg comes with it, as `ffmpeg-static`. That package downloads its binary from an install script, and pnpm does not run those until you allow them: if `record()` says ffmpeg is missing, run `pnpm approve-builds`, put an `ffmpeg` on the `PATH`, or point `FFMPEG_PATH` at one. `record()` checks before it opens a browser.

## Quick start

```ts
import { record } from '@humanjs/recorder';

// Record a session to mp4
await record({ output: 'demo.mp4' }, async (human) => {
  await human.goto('https://your-app.com');
  await human.type('#search', 'humanjs');
  await human.press('Enter');
});

// Timeline-only — no video overhead
const rec = await record(async (human) => {
  await human.goto('https://your-app.com');
  await human.click('#login');
});
await rec.toTimeline('actions.json');
```

`record()` launches a browser (or [uses yours](#recording-a-logged-in-flow)), opens a page, creates a humanized session, runs the callback, manages the entire lifecycle — and returns a `Recording` you can export to any supported format.

## API shape

Two overloads — pass options when you have them, skip them when you don't:

```ts
// No options needed
const rec = await record(async (human) => { ... });

// With options
const rec = await record({ output: 'demo.mp4', personality: 'careful' }, async (human) => { ... });
```

The returned `Recording` has:

| | |
|---|---|
| `rec.save(path)` | Write any of the formats below; the extension picks which. This is what `output` uses. |
| `rec.toVideo(path, options?)` | Write an mp4 or webm. Repeatable. |
| `rec.toGif(path, options?)` | Write an animated GIF (palette-optimized, defaults to 15fps). Repeatable. |
| `rec.toTimeline(path)` | Write the structured JSON timeline. Repeatable. |
| `rec.toHumanJS(path)` | Write a runnable HumanJS script that replays the session. |
| `rec.toPlaywright(path)` | Write a `@playwright/test` spec (humanized — uses HumanJS). |
| `rec.timeline` | Read the in-memory `Timeline` object. |
| `rec.durationMs` | Wall-clock duration of the recorded window. |
| `rec.hasVideo` | True if frames were captured (i.e. `output` was a video or a GIF). |
| `rec.dispose()` | *Optional.* Release the captured-frames temp directory early — otherwise it is deleted when the process ends. After this, `toVideo` / `toGif` throw; `toTimeline` still works. Idempotent. |

The exporters are **repeatable and interleavable** — they read the captured frames, they don't consume them. If `output` was passed to `record()`, the matching exporter has already run for you, but you can still call any other exporter (or call the same one again to a different path) on the returned recording. Want mp4 and GIF from the same recording? Just do both:

```ts
const rec = await record({ output: 'demo.mp4' }, async (human) => { ... });
await rec.toGif('demo.gif', { width: 720 });
await rec.toTimeline('demo.json');
// Done. No explicit cleanup needed for one-shot scripts.
```

Captured frames live in a temp dir under `os.tmpdir()`. They are deleted when the process exits, or by the next recording if the process was killed first, so casual scripts don't have to think about lifecycle. For long-running services or anywhere you want predictable disk usage, call `await rec.dispose()` (idempotent) or use `await using rec = await record(...)` (TypeScript ≥ 5.2 / Node ≥ 20.4).

## Options

```ts
await record(
  {
    output: 'demo.mp4',          // .mp4 / .webm / .gif / .json / .spec.ts / .ts — omit to save nothing
    quality: 'high',             // 'fast' | 'standard' | 'high' (default) | 'lossless'
    captureInputs: true,         // capture typed/pasted text for code export (default; passwords masked)
    url: 'https://example.com',  // optional — open this first; the video starts once it has loaded
    personality: 'careful',      // any PersonalityConfig
    seed: 'session-42',          // deterministic when set
    viewport: { width: 1920, height: 1080 }, // not with myBrowser or cdpUrl, which keep the window's size
    headless: false,             // defaults false so you can watch the recording
                                 // (headless, viewport, channel, launch and context are for a
                                 // browser that record() launches, not for myBrowser or cdpUrl)
    cursor: true,                // auto-install visible cursor overlay (default true)
    userDataDir: './.profile',   // persistent profile — stay logged in across runs
    myBrowser: true,             // OR a window in the browser you have open (wins over userDataDir)
    cdpUrl: 'http://localhost:9222', // OR in a browser you launched (wins over both)
    channel: 'chrome',           // launch installed Chrome instead of bundled Chromium
    launch: { args: ['--no-sandbox'] },  // forwarded to chromium.launch()
    context: { locale: 'en-US' },         // forwarded to browser.newContext()
  },
  async (human, page) => {
    // human is the @humanjs/playwright session — all primitives available
    // page is the underlying Playwright Page, in case you need it
    await human.click('#start');
    await human.scroll('#features');
    await human.read('#hero p');
  },
);
```

**No-video mode**: omit `output` entirely (or call `record(fn)` with no options), or give it a `.json`, `.spec.ts` or `.ts`. No screenshot polling, no temp files, no encoding overhead. The structured timeline is still captured.

## Recording a logged-in flow

By default each `record()` call uses a fresh, signed-out browser. Three ways to record something behind a login:

```ts
// A window in the browser you have open, with your logins and extensions
await record({ output: 'dashboard.mp4', myBrowser: true }, async (human) => {
  await human.goto('https://app.example.com/dashboard');
});

// A persistent profile: sign in once (in a headed run), reuse it forever
await record({ output: 'dashboard.mp4', userDataDir: './.humanjs-profile' }, async (human) => {
  await human.goto('https://app.example.com/dashboard');
});

// A window in a browser you launched yourself
//   chrome --remote-debugging-port=9222 --user-data-dir="$HOME/.humanjs-chrome"
await record({ output: 'flow.mp4', cdpUrl: 'http://localhost:9222' }, async (human) => {
  await human.goto('https://app.example.com/dashboard');
});
```

> **With `myBrowser`, your script acts with your accounts**, and the recording shows what is on your pages: names, mail, balances. Watch a recording before you share it. The permission your browser gives is for the whole profile, not for one site: whoever connects can reach every tab, and every site you are signed in to.

- **`myBrowser`** takes `true`, or the name of the browser if several are open (`'chrome'`, `'dia'`, …). You tick a checkbox once, and your browser asks for permission when the script connects. HumanJS writes what to do to stderr. [The library's README](https://github.com/totigm/humanjs/blob/main/packages/playwright/README.md#use-the-browser-you-already-have-open) has the steps, the names and what to expect. It needs Chrome 144 or later, or a browser made from it. So far it has only been tried with a test copy of Chromium.
- **`cdpUrl`** works in the same way with a browser you started with `--remote-debugging-port`. Chrome ignores that port on the profile you use every day, so give it a `--user-data-dir` of its own.
- **`userDataDir`** keeps cookies and logins across runs, in a dedicated profile that starts empty.
- **`channel`** (`'chrome'` / `'msedge'`) swaps the binary but, on its own, still uses a fresh profile.

With `myBrowser` and `cdpUrl`:

- **The recording is of a window of HumanJS's own.** Your tabs are left alone, and have no cursor drawn on them. `record()` closes its window at the end, also when your callback throws, and the browser stays open. If you stop the script with Ctrl-C, the window stays for you to close.
- **A tab opened from a link with Cmd, Ctrl or Shift, or with a middle click, counts as yours**, also when your callback did it, for example with `human.press('Mod+Enter')`. Your browser does not say who opened it. It stays open at the end, together with the window it is in.
- **The video has the size of the page in that window**, in screen pixels, so twice as many each way on a screen with a scale of 2. `viewport` does not apply, and `quality` decides only the encoding. For a fixed size, use a browser that `record()` launches.
- **They need Playwright 1.61 or later.** The rest of this package works from 1.49.

## Quality presets

Pick the preset that matches the recording's purpose:

| Preset | Viewport | Capture | CRF | ffmpeg preset | tune | Use case |
|---|---|---|---|---|---|---|
| `'fast'` | 1280×720 | JPEG q=85 | 23 | `fast` | — | Iteration, throw-away recordings |
| `'standard'` | 1920×1080 | JPEG q=90 | 20 | `fast` | — | CI dashboards, casual demos |
| **`'high'`** (default) | 1920×1080 | JPEG q=95 | 18 | `slow` | `animation` | Marketing, tutorials, portfolio output |
| `'lossless'` | 1920×1080 | PNG | 12 | `veryslow` | `animation` | Archival, edit source |

Individual encoding knobs (`crf`, `preset`, `tune`) are exposed through `@humanjs/playwright`'s `Recording.toVideo()` for advanced use — see [`@humanjs/playwright`](../playwright#recording).

## When to use `record()` vs `human.record()`

| Use this | When |
|---|---|
| **`record()` from `@humanjs/recorder`** | You want lifecycle managed for you. The returned `Recording` still gives full programmatic access — `toTimeline()`, in-memory `.timeline`, `.durationMs`. |
| **`human.record(cb)` from `@humanjs/playwright`** | You already have a Playwright setup, need multi-page flows, or want to record a slice of a longer session. |

Both paths produce identical Recording objects — `record()` is a thin wrapper around `human.record()` plus lifecycle management.

## License

MIT
