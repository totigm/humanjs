# @humanjs/playwright

<p>
  <a href="https://www.npmjs.com/package/@humanjs/playwright"><img alt="npm" src="https://img.shields.io/npm/v/@humanjs/playwright"></a>
  <a href="https://www.npmjs.com/package/@humanjs/playwright"><img alt="downloads" src="https://img.shields.io/npm/dt/@humanjs/playwright"></a>
  <a href="https://github.com/totigm/humanjs"><img alt="GitHub" src="https://img.shields.io/badge/GitHub-totigm%2Fhumanjs-181717?logo=github"></a>
  <a href="https://github.com/totigm/humanjs/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/totigm/humanjs/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/totigm/humanjs/blob/main/LICENSE"><img alt="license" src="https://img.shields.io/npm/l/@humanjs/playwright"></a>
  <a href="https://humanjs.dev"><img alt="website" src="https://img.shields.io/badge/website-humanjs.dev-emerald"></a>
</p>

Humanize Playwright sessions for AI agents, QA tests, and demos. Drop-in adapter for an existing Playwright `Page`.

## Install

```bash
pnpm add @humanjs/playwright playwright
```

That is all it takes to drive a browser. [Exporting a recording](#recording) as video or GIF also needs ffmpeg, which is not installed for you: see [Getting ffmpeg](#getting-ffmpeg).

`playwright` is a peer dependency — bring your own version.

## Quick start

```ts
import { chromium, createHuman } from '@humanjs/playwright';

const browser = await chromium.launch();
const page = await browser.newPage();

const human = await createHuman(page, {
  personality: 'careful', // careful | fast | distracted | precise
  seed: 'session-42',     // deterministic for tests
  speed: 'human',         // human | fast | instant
});

await human.goto('https://example.com');

// Mouse: real Bezier path, velocity profile, pre-click hover dwell.
await human.click('button:has-text("Sign in")');

// Keyboard: per-key rhythm, optional QWERTY typos, Backspace recovery,
// occasional mid-word think pauses. The typed string is *not* echoed to
// plugin params — `params.length` only, by design.
await human.type('input[name="email"]', 'gonzalo@example.com');
```

### Options

| `createHuman` option | Default | |
|---|---|---|
| `personality` | `'careful'` | A preset name, `{ extends, …overrides }`, a full `Personality`, or `blend(a, b, t)`. See [`@humanjs/core`](../core/README.md). |
| `seed` | random | Any string or number. The same seed gives the same session. |
| `speed` | `'human'` | See below. |
| `plugins` | `[]` | Observers of every action. See [`@humanjs/core`](../core/README.md). |
| `cursor` | `true` | The visible cursor. `false` leaves the page untouched (do that in CI); an object styles it. |
| `initialMousePosition` | `{ x: 0, y: 0 }` | Where the first path starts, if you already moved the mouse. |

### Speed modes

- `'human'` (default) — full humanization on every action.
- `'fast'` — humanized but accelerated.
- `'instant'` — bypass humanization entirely; uses Playwright's native methods. Per-key events still fire for `type()`. Right for CI.

### Determinism

Pass a `seed` and every random decision (path curvature, typo placement, keystroke jitter) becomes reproducible. Same seed + same personality + same value = same keystrokes.

### Playwright Test fixture

Writing `@playwright/test` specs? Import from the `@humanjs/playwright/test` subpath instead of constructing a `Human` in every test. It extends Playwright's `test` with a `human` fixture — seeded from the test title (deterministic per test) and instant in CI / humanized locally:

```ts
import { test, expect } from '@humanjs/playwright/test';

test('checkout flow', async ({ human, page }) => {
  await human.goto('/');
  await human.click(page.getByRole('button', { name: 'Buy now' }));
  await expect(page).toHaveURL(/checkout/);
});
```

Customize per file (or per project via `playwright.config.ts` `use`) with the `humanOptions` option:

```ts
test.use({ humanOptions: { personality: 'distracted', speed: 'human' } });
```

Requires `@playwright/test` (an optional peer — you already have it to run the tests).

When a humanized action's target moves while the cursor is on its way to it, the fixture leaves a `target shifted` annotation on the test — see [What a humanized action guarantees](#what-a-humanized-action-guarantees).

### Primitives

The full `Human` surface, at a glance. Each one fires real DOM events through Playwright; the humanization wraps the timing and the path, not the dispatch.

| Primitive | Purpose |
|---|---|
| `goto(url)` | Navigate the page. |
| `click(target)` | Bezier path → pre-click hover dwell → click. Occasionally near-misses (cursor wobble outside the target, then corrects) per `personality.mouse.misclickProbability`. |
| `rightClick(target)` | Same as `click` but with `button: 'right'`. Fires `contextmenu`. Same near-miss behavior. |
| `doubleClick(target)` | Same motion as `click`; dispatches a double click. |
| `drag(from, to)` | Two-phase Bezier (to start → mouse down → curve to end → mouse up). A drop target that is off screen is scrolled to, with the button held if both ends do not fit on the screen together. Both endpoints accept `Locator \| string \| Point` — `Point` is essential for canvas / SVG / slider drags. Both endpoints independently near-miss per `misclickProbability` — a drag may wobble on the grab, the drop, both, or neither. |
| `hover(target)` | Walk to the element and settle. No click. Hover-state UI (tooltips, dropdowns) fires. |
| `move(target)` | Walk to a `Locator \| string \| Point`. Pure positional motion. No dwell, no element interaction — use this when you want the cursor parked somewhere with no implied click. |
| `type(target, value)` | Clicks the field for focus, then per-key rhythm with optional typos + Backspace recovery. Date, time, month, week and color inputs get the value whole, as HTML writes it (`'2026-02-02'`, `'13:45'`, `'#ff8800'`), from `paste` as well. |
| `paste(target, value)` | Clicks the field for focus, then `insertText` — instant insertion, no per-character timing. Cmd-V semantic. |
| `clear(target)` | Clicks the field, selects all, deletes. Pair with `type` to replace a value. |
| `check(target)` / `uncheck(target)` | Tick or untick a checkbox or radio. Clicks only if the state has to change. |
| `selectOption(target, values)` | Choose option(s) in a native `<select>`: the cursor moves to it, then the value is set. Returns the selected values. |
| `selectText(target, options?)` | Highlight an element's text, or just `{ text }` inside it. |
| `upload(target, files)` | Attach file(s) to a file input, without the OS dialog. |
| `press(key)` | Single key (`'Tab'`) or chord (`'Mod+S'`). See [Keyboard](#keyboard) below. |
| `read(target)` | Dwell as a reader would. Cursor scans across the text in humanized mode. See [Reading](#reading). |
| `scroll(target?)` | Multi-segment wheel motion, bell-curve velocity, optional mid-scroll pauses. See [Scrolling](#scrolling). |
| `sleep(ms)` | Re-exported from `@humanjs/core` for convenience. |
| `record(fn)` | Wrap a block and export as mp4 / gif / JSON. See [Recording](#recording). |

These forward to the Playwright page as they are, so `human` can stay the one object you hold: `reload`, `goBack` and `goForward` (which plugins and recordings see), and `url()`, `title()`, `content()`, `pageText()`, `outline(target?)`, `screenshot()`, `pdf()`, `waitForURL()`, `waitForLoadState()`, `setViewportSize()` and [`emulateMedia()`](#media-emulation).

`outline()` returns the page's accessibility tree as YAML, every element by role and name. It is the quickest way to see what a `getByRole` target should say.

Targets accept a Playwright `Locator` or any selector string `page.locator()` takes: `'role=button[name="Save"]'`, `'text=Save'`, `'#save'`. A bare name is not one of them: `'Save changes'` is read as CSS. The click family, `move` and `drag` additionally accept raw `Point` coordinates. Auto-scroll fires for any element-bound primitive when the target is outside the viewport — humanized scroll in normal speed modes, `scrollIntoViewIfNeeded` in `'instant'`. A target scrolled out of a list, a sidebar or an embedded document is scrolled to in there first, and the page only moves if it still has to.

Near-miss (cursor wobble before committing — see `personality.mouse.misclickProbability`) applies to the primitives that commit a button event at the resolved coordinates: `click`, `rightClick`, both `drag` endpoints, and the implicit focus-acquiring click inside `type` / `paste` (the keystrokes themselves are unaffected). `hover`, `move`, `press`, `read`, and `scroll` never misclick, by design — a wobble would trigger handlers on the wrong element for `hover`, and would contradict the explicit-coordinate contract for `move`. The misclick is also skipped when the cursor is already on the target (no approach means nothing to miss).

Overshoot (`personality.mouse.overshootProbability`) is about arriving: with that probability the cursor passes its aim point by a few pixels, stops, and comes back, the way a quick reach does. It applies to `click` and everything that clicks, `hover`, `move`, the approach of `selectOption` / `upload` / `selectText`, and the grab of a `drag`. Not to its drop, where the button is already down, nor to short moves, which have no momentum. A `move` cannot tell that you are holding a button through `page.mouse.down()`: for strokes that have to end exactly, use `drag` or set the probability to `0`. What the action does is the same either way: it lands on the point it would have landed on.

### What a humanized action guarantees

A plain `locator.click()` is atomic: Playwright checks the element is visible, stable, enabled and actually receiving events at the click point, then clicks. A humanized click is not atomic — it measures the target, spends most of a second walking the cursor over, settles, and only then presses. Pages move in that time.

So the press goes through the locator too. Once the cursor has arrived, the click is dispatched with `locator.click()` at the exact spot the cursor is resting on, which means:

- **It succeeds when the plain click would, and fails with the same error when it would not.** A target covered by a cookie banner, a disabled submit button, an element that never becomes visible: each waits and then throws Playwright's own timeout, naming what got in the way — in `'human'` and `'instant'` alike. A test cannot pass at your desk and fail in CI because the two speeds disagreed about the page.
- **It lands on the element you asked for.** The spot is on the element itself, not only inside its box, which for a link that wraps onto a second line or a rotated card is not the same thing. If the layout shifts during the approach — an image loads, a row is inserted above — the cursor walks the extra distance to where the target went, then clicks it there.

The same holds for everything built on a click (`rightClick`, `doubleClick`, the focusing click inside `type` / `paste` / `clear`, `check` / `uncheck`), for `hover`, and for the grab of a `drag`. `type`, `paste` and `clear` also fail on a read-only field, which a click does not mind. The *drop* of a drag is not checked: mid-drag, the thing under the cursor is the element being dragged. A drag that cannot be finished fails with the button released, and without clicking its source.

Raw `Point` targets have no element to check against. The caller owns the coordinates, and the click goes to whatever is there.

#### When the target moves

Re-aiming keeps the action correct, but the shift itself is worth knowing about. A person cannot re-aim mid-reach: where HumanJS had to follow a target, a real user would have clicked whatever slid under their cursor. That is a layout bug, and one a straight Playwright run cannot see, because it never takes long enough to be overtaken.

Every action that had to re-aim says so on its result:

```ts
import { createHuman, targetShiftReporter } from '@humanjs/playwright';

const human = await createHuman(page, {
  plugins: [targetShiftReporter(console.warn)],
});

await human.click('#save');
// click #save: target moved 60px down while the cursor was on its way to it
```

`targetShiftReporter` is a three-line plugin over the underlying data — `ActionResult.targetShifts`, an array of `{ dx, dy }` in CSS pixels, one entry per re-aim, which any plugin's `afterAction` receives. The same array is written to the matching event in a recorded timeline. The [Playwright Test fixture](#playwright-test-fixture) installs the reporter for you and attaches each line to the test as an annotation, so it shows in the HTML report.

A target that keeps moving is followed three times; after that the cursor stops chasing and the click — still element-relative — lands as soon as the element holds still. Nothing is reported on a page that held still, and nothing in `'instant'`, which has no approach to be overtaken during. A target that moved and is still under the cursor, like a button that lifts on `:hover`, is not reported either: a person pressing there presses it too.

### Media emulation

`emulateMedia` forwards to Playwright and covers the CSS media features a real user's machine would set: `prefers-reduced-motion`, `prefers-color-scheme`, `forced-colors`, print media, and `prefers-contrast` (Playwright 1.51 or newer).

```ts
await human.emulateMedia({ reducedMotion: 'reduce' });
await human.goto(url); // now renders the reduced-motion path
```

The reduced-motion branch is the one worth calling out. It is normally impossible to exercise without changing an OS setting, so it ships unverified even in projects that wrote it carefully — and it is exactly the branch that breaks silently, because the people who rely on it are the least likely to file a bug. Checking it costs one line.

Settings persist across navigations until changed. Pass `null` for a feature to stop emulating it and fall back to the host's own setting:

```ts
await human.emulateMedia({ colorScheme: 'dark' });   // check the dark theme
await human.emulateMedia({ colorScheme: null });     // back to the host setting
```

Not a humanized action — no plugin events fire, and it is unaffected by `speed`.

One thing to know about forced colors: Chromium 159 and later lose them in a screenshot that is larger than the viewport (`fullPage: true`, or an element taller than the window), and in every screenshot after it, although the page still reports them as active. Capture the viewport and scroll, or call `emulateMedia({ forcedColors: 'active' })` again afterwards. Recordings capture the viewport, so they are not affected.

### Touch

On a browser context created with `hasTouch: true` — a Playwright device descriptor, a mobile project in `playwright.config.ts` — HumanJS points with a finger instead of a cursor. Nothing in your script changes:

```ts
import { devices } from 'playwright';

const context = await browser.newContext({ ...devices['Pixel 7'] });
const page = await context.newPage();
const human = await createHuman(page); // human.pointer === 'touch'

await human.click(page.getByRole('button', { name: 'Menu' }));      // a tap
await human.scroll('#pricing'); // a swipe
await human.type('#email', 'ana@example.com'); // tap to focus, then type
```

The pointer is chosen by the `pointer` option:

- `'auto'` (default) — a finger on a context Playwright will tap in, a cursor everywhere else. The check asks Playwright, not the page, so a touchscreen laptop or a page that reports touch points on a desktop context still gets the mouse.
- `'touch'` — insist on a finger. Throws at `createHuman` when the context was not created with `hasTouch: true`, naming the fix.
- `'mouse'` — keep the cursor even on a phone context.

`pointer` only chooses which input HumanJS dispatches on the context you created. It does not set a user agent, emulate a device, or change what the page can see about the browser — the context does all of that, exactly as it does for plain Playwright.

What each primitive does with a finger:

| Primitive | On touch |
|---|---|
| `click`, `check`, `uncheck`, the focus press of `type` | A tap through `locator.tap()`. The reach keeps its time but draws no path (a finger has no trail), and the pre-press dwell is kept. Covered, disabled and moving targets behave exactly as with the mouse — see [What a humanized action guarantees](#what-a-humanized-action-guarantees). No misclick: a finger doesn't skid off a target on its way there. |
| `doubleClick` | Two taps at one spot, which the page receives as one `dblclick`. |
| `hover`, `move` | The target is brought into view and the hand takes its time to reach it, with a dwell at the end for `hover` — and nothing is dispatched. A touch screen has no hover, so a page that only reveals something on hover is reporting a real bug. |
| `scroll` | A swipe: strokes that start and end at rest (no fling), measured after each one and corrected until the page is within 2px of the goal. |
| `drag` | Press, a hold, a slide along a humanized path, lift. Nothing may be covering the grab. A drag that cannot be finished is cancelled, not lifted, so its source is not tapped. |
| `rightClick` | The right-button click Playwright sends. See the limits below. |

The overlay follows: with `cursor` on, there is no arrow on a phone — a contact point appears where the finger lands, ripples on a tap, follows a swipe or drag, and fades on lift. It shows in recordings.

The [Playwright Test fixture](#playwright-test-fixture) needs nothing extra: on a mobile project the context has `hasTouch`, so the fixture's `human` taps.

**Limits on touch.**

- Swipes and touch drags are dispatched through the Chrome DevTools Protocol, so they are Chromium-only. On WebKit and Firefox, `scroll` moves the page in the same humanized steps with plain scrolling (no touch events), and `drag` falls back to the mouse drag Playwright would do.
- A long press is not a context menu in emulated mobile Chromium — a held touch fires no `contextmenu` there — so `rightClick` stays the right-button click plain Playwright sends, rather than pretending to be a gesture the page never sees.
- Both ends of a `drag` have to fit on the screen together: a finger that is holding something cannot scroll the page, so a drag further than that fails before it starts.
- There are no multi-touch gestures (pinch, two-finger scroll, rotate). Playwright exposes none to build on.
- The timeline records `pointer: 'touch'` for information; replaying it uses whatever pointer the replaying page has.

### Keyboard

```ts
await human.press('Tab');               // single key
await human.press('Mod+S');             // cross-platform save (Meta on Mac, Control elsewhere)
await human.press('Cmd+Shift+P');       // literal Meta+Shift+P on every OS
await human.press('Control+C');         // literal Ctrl+C
await human.press('Shift+ArrowDown');   // extend selection down
```

`press` accepts a single key or a keyboard chord. IDE autocomplete enumerates every `Modifier+Key` combination — type `'Shift+'` and you get `Shift+A`, `Shift+B`, …, `Shift+Tab`, etc. as completions.

**Modifier rules:**

| Token | Resolves to | Notes |
|---|---|---|
| `Mod` / `CmdOrCtrl` / `CommandOrControl` | `Meta` on macOS, `Control` elsewhere | The right token for cross-platform app shortcuts. All three are aliases; `Mod` is shortest. |
| `Cmd` / `Command` / `Meta` / `Win` / `Super` | `Meta` keycode | Literal — does **not** auto-translate to `Control`. Same physical key on every OS. |
| `Ctrl` / `Control` | `Control` keycode | Literal — stays `Control` everywhere, so Mac-specific things like terminal `Ctrl+C` still work. |
| `Alt` / `Option` / `Opt` | `Alt` keycode | Literal. |
| `Shift` | `Shift` keycode | Literal. |

Modifiers are case-insensitive at runtime. Letters follow the keyboard:

- On its own, a letter is the character it is: `press('a')` types `a`, `press('A')` types `A`.
- In a chord it names a key, and the page sees what a keyboard would send: `event.key` is `'s'` for `Mod+S`, and `'S'` only with `Shift` held.

The plus key is written as it is: `press('+')`, `press('Mod++')`.

Modifier typos (`'Mosd+S'`) are caught at compile time — the modifier union is closed.

**Escape hatch for uncommon keys.** Uncommon keys (`'BracketLeft'`, `'NumpadAdd'`, locale-specific keys) and 3+ modifier chords aren't in the typed `KeyOrChord` union. Cast at the call site — the runtime parser handles them:

```ts
import type { KeyOrChord } from '@humanjs/playwright';

await human.press('Mod+BracketLeft' as KeyOrChord);
await human.press('Ctrl+Shift+Alt+K' as KeyOrChord);
```

Why a cast? Including a `(string & {})` escape hatch in the type collapses TypeScript's literal-template IntelliSense, so `'Shift+...'` completions disappear. Autocomplete wins for the 95% case; the cast handles the 5%.

**Keys keep a human distance.** A `press` right after another key, from `press` or at the end of a `type`, waits for as long as the personality takes between two keys of a word. After a click or a pause there is nothing left to wait for, and in `'instant'` there never is.

**Press does NOT move the cursor** — keyboard input dispatches against focus, not cursor position. Compose with `click` / `hover` / `move` when you need both.

### Typing

```ts
await human.type('input[name="email"]', 'gonzalo@example.com');
```

`type` simulates a real keyboard. Per-key delays scale with the personality's typing speed (with jitter); the `distracted` personality occasionally injects QWERTY typos and recovers them with `Backspace`. Single ASCII characters route through Playwright's `keyboard.press` so per-key handlers (autocomplete, validation) fire; non-ASCII characters fall back to `keyboard.insertText` since `press` is keyboard-layout-aware and can't reliably synthesize `é` or `🎉` on every layout. An emoji is one keystroke, however many code units it takes.

The text goes after whatever the field already holds, wherever the click landed. To replace that, `clear` the field first. The target can be the field's `<label>`, or part of a rich-text editor, like one paragraph: the text then goes after what that part holds. A page that selects a field's content when it is entered, or an input mask that places the caret itself, still has its way.

Firefox is the exception for `email` and `number` fields: it has no way to place a caret in them, so there the text goes where the click landed. Through a `<label>`, it replaces what such a field holds, in WebKit too. `clear` first and it makes no difference.

A line break in the text (`\n`, `\r\n`) is one press of Enter. A tab is the Tab key: it moves the focus, and the rest of the text goes to the next field. All of this holds at every speed, `'instant'` included.

Like every other element-bound primitive, `type` clicks the field first to focus it — a real user moves the cursor to the input and clicks; they don't teleport-focus a field. That is so at every speed, so a field that is covered, disabled or read-only fails the action at every speed. The implicit click is a sub-step of the `'type'` action, not its own timeline event.

**Privacy.** The typed value is never echoed to plugin params. The `'type'` action surfaces only `{ target, length }` — by design, since this argument may carry passwords, tokens, or other secrets. An action that fails does not repeat it in its error either.

In `'instant'` speed mode, the humanized loop is bypassed for Playwright's `keyboard.type(value)` — per-key events still fire, just without the timing.

### Pasting

```ts
await human.paste('textarea', longCodeBlock);
```

The Cmd-V semantic. `paste` clicks the field for focus (same mouse-led pattern as `type`), then dispatches the value via `page.keyboard.insertText` — instant, no per-character timing, the value lands in the field in a single beat, after whatever it already holds.

When to use which:

- **`type`** — short strings where the per-key rhythm is the showcase (form fills, search queries, demo content). Slow on long input by design.
- **`paste`** — long content where humanized typing would be slow and uninformative (code blocks, multi-paragraph text, anything you'd realistically Cmd-V into the field).

`paste` does NOT fire the page's `paste` event. If you need that, drive it yourself: write to the clipboard, focus the field, then `human.press('Mod+V')`.

**Privacy.** Same posture as `type` — `{ target, length }` only.

### Dragging

```ts
await human.drag('#card-1', '#slot-3');                       // selector → selector
await human.drag('#slider-thumb', { x: 800, y: 450 });        // selector → Point
await human.drag('#card', locator);                           // any combination
```

Two-phase Bezier motion: walk to `from`, press the left button, curve to `to` with the button held, release. Each endpoint accepts a `Locator`, a CSS selector, or a raw `Point` coordinate.

The `Point` form is essential for canvas / SVG drags where the destination isn't a DOM element — sliders, signature pads, freehand drawing tools. The selector-to-Point shape is the canonical "drag this thumb to that position" pattern.

Both Bezier paths (start-to-`from` and `from`-to-`to`) are humanized independently with their own curvature and jitter, so drags don't trace robotic straight lines mid-flight.

Auto-scroll fires on both endpoints when needed — if the destination is below the fold, the cursor scrolls to bring it into view before releasing, the way a real user would scroll-to-grab then scroll-to-drop. Raw `Point` endpoints opt out of auto-scroll (explicit coordinates are the caller's responsibility).

### Reading

```ts
await human.read('p.welcome');
```

`human.read()` dwells like a real reader — pause-time scaled by the target's word count and the personality's reading WPM (with personality-controlled jitter).

**Target options:**

- `string` — Playwright-compatible selector
- `Locator` — a pre-built Locator
- `{ text: '...' }` — literal text, no DOM lookup
- `{ words: 42 }` — pre-counted; skips text extraction entirely

**Reading kinds** scale the dwell on top of `personality.reading.wpm`:

- `'prose'` (1.0×) — default for non-code targets
- `'code'` (0.4×) — slower; auto-detected when the target is a `<pre>` or `<code>` element
- `'scan'` (1.8×) — explicit skim mode

```ts
await human.read('.article-body');                     // prose, default
await human.read('pre.snippet');                       // 'code' auto-detected from <pre>
await human.read('ul.changelog', { kind: 'scan' });    // explicit skim
```

Explicit `kind` always wins over auto-detection.

**Eye-scan cursor motion** runs during the dwell by default:

```ts
await human.read('article');                       // motion: on
await human.read('article', { withMotion: false }); // motion: off
```

The cursor walks a humanized L→R sweep through every line of text that is on screen and emits a small return-saccade between lines — same `mousemove` events a real reader would dispatch (so reading-time tooltip / hover handlers fire). It takes as long as the read does: where there are too many short lines for that, as in a table, the sweeps get coarser and then skip lines. Pass `{ withMotion: false }` when you only care about the temporal pattern (typical AI-agent use case).

For demos and screen recordings, pair it with `installMouseHelper(page)` to render a visible cursor that follows the synthetic motion:

```ts
import { createHuman, installMouseHelper } from '@humanjs/playwright';

const page = await context.newPage();
await page.goto('https://example.com/article');
await installMouseHelper(page);

const human = await createHuman(page, { personality: 'careful' });
await human.read('article');
```

A page has one cursor however many times it is installed. `createHuman` installs one too, unless you pass `cursor: false`; an install that came first, on the page or on its context, stays and keeps its style. An iframe shows a cursor only while the pointer is over it.

A target that is missing, or that matches several elements, fails with Playwright's own error, like it does for every other primitive.

**Returns** a `ReadResult`:

```ts
const { words, durationMs, kind } = await human.read('main');
```

Useful for test assertions or surfacing reading metadata in a UI.

**Privacy**: the read text is never echoed to plugin params. `read` actions surface only `{ target, kind }`, and the `ReadResult` afterwards — the content itself stays out of telemetry by design, same posture as `human.type()`.

### Scrolling

```ts
await human.scroll();           // ~one viewport down, humanized
```

`human.scroll()` produces multi-segment scroll motion with a bell-curve velocity profile (slow start, fast middle, slow end), optional mid-scroll micro-pauses, and — for the `distracted` personality — occasional overshoot + correction. Page scrolls dispatch real `wheel` events; container scrolls advance the element's scroll position directly (more reliable inside nested overflow containers).

A page scroll moves the page. Where the cursor is resting on a list or an iframe that would take the wheel for itself, the page's position is stepped directly until that is out of the way.

**Target options:**

```ts
await human.scroll();                       // 'natural' — ~one viewport
await human.scroll('top');                  // to the top
await human.scroll('end');                  // to the bottom
await human.scroll({ by: 800 });            // relative pixel delta (negative = up)
await human.scroll({ to: 1500 });           // absolute scroll position on the chosen axis
await human.scroll('#pricing');             // by selector — scroll until in view
await human.scroll(locator);                // by Locator
```

**Element-target alignment** matches native `scrollIntoView`:

```ts
await human.scroll('#hero', { block: 'center' });   // 'start' | 'center' | 'end' | 'nearest'
```

`'nearest'` is a useful default for "make sure this element is visible without moving more than necessary" — it stays put if the element is already fully in view, otherwise scrolls to the closest edge.

**Scroll inside a scrollable container**, not the page:

```ts
await human.scroll('end', { within: '#messages' });               // chat thread to latest
await human.scroll('#newest-item', { within: '.feed', block: 'end' });
await human.scroll({ by: -200 }, { within: modalBody });          // scroll up inside a modal
```

Every target shape (`'natural'`, `'top'`, `'end'`, selectors, `{ by }`, `{ to }`) applies relative to the container. A selector means what it means on the page, so it can start at the container or above it, and only what the container holds counts, so it does not have to be unique on the page; a `Locator` is used as it is. In humanized mode the cursor walks over to the container's center (so an `installMouseHelper` overlay reads as "human hand on the wheel") and each segment advances the container's `scrollLeft` / `scrollTop` directly — more reliable than wheel events inside nested overflow containers. In `'instant'` mode the container's scroll position is set with a single `scrollTo` call.

**Horizontal scroll** via `axis: 'x'` — same target shapes apply to the X axis:

```ts
await human.scroll('end', { axis: 'x' });                         // to the right edge
await human.scroll({ by: 400 }, { axis: 'x' });                   // 400px right
await human.scroll('#card-5', { axis: 'x', block: 'center' });    // carousel to a card
await human.scroll('end', { within: '#kanban', axis: 'x' });      // kanban board to the right end
```

Defaults to `'y'`. Combine with `within` for horizontal scrolling inside a container (carousels, kanban boards, sideways galleries).

**Force overshoot** even when the personality wouldn't choose one — useful for demos and screen recordings where the humanization signal needs to read clearly:

```ts
await human.scroll('#footer', { overshoot: true });
```

**Returns** a `ScrollResult`:

```ts
const { from, to, distance, durationMs } = await human.scroll('end');
```

`to` is where the surface ended, read back from the page. Whatever the motion left undone is made up before returning, so `'human'` and `'instant'` end in the same place; a snap point can still pull the position to the nearest slide, and `to` then says so. If the page changed size on the way, an element target is measured again and followed, and a feed that grew is not chased.

A page that does not scroll for whoever is using it, as behind an open dialog that sets `overflow: hidden`, does not scroll here either, at any speed, and `to` is where it was. The humanized speeds still turn the wheel, for pages that listen to it.

Positions are the browser's own. They are negative where the content starts at the far edge: a chat thread laid out with `column-reverse`, a row that runs from right to left. `'top'` and `'end'` still mean the top and the bottom there, or the left and the right. `{ by }` and `{ to }` take a number, `Infinity` included, and throw on anything else.

A target or container that is missing, or that matches several elements, fails with Playwright's own error. An element that is on the page but not rendered (`display: none`) has nowhere to scroll to, and the scroll stays put.

In `speed: 'instant'`, the page jumps directly via `window.scrollTo` — no wheel events — but the action still fires for observability.

The full set of personality settings is documented in [`@humanjs/core`](../core/README.md).

### Recording

```ts
import { chromium, createHuman, installMouseHelper } from '@humanjs/playwright';

const browser = await chromium.launch({ headless: false });
const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
const page = await context.newPage();

// Visible cursor overlay so the recorded video shows mouse motion.
await installMouseHelper(context);

const human = await createHuman(page);

const rec = await human.record(async () => {
  await human.click('#login');
  await human.type('#email', 'demo@humanjs.dev');
});

await rec.toVideo('demo.mp4');
await rec.toTimeline('demo.json');
await browser.close();
```

`human.record(cb)` takes a screenshot of the page at the target FPS, writes each frame to a temp directory, then assembles them via ffmpeg when you call an exporter:

- `rec.save(path)` — picks the exporter from the extension: `.mp4` `.webm` `.gif` `.json` `.spec.ts` / `.test.ts` `.ts`. Anything else is refused before any work is done.
- `rec.toVideo(path)` — `.mp4` (H.264 / yuv420p) or `.webm` (VP9). H.264 needs even sides, so an `.mp4` of an odd viewport (375×667, say) loses its last column or row of pixels. If the page changes size while you record, the video has room for the largest, and shows each at its own scale.
- `rec.toGif(path, { fps?, width? })` — palette-optimized animated GIF (`palettegen` + `paletteuse`, Bayer dither). Defaults to 15 fps, source viewport size.

A recording that should begin on a page takes it as an option: `human.record({ url: 'https://example.com' }, fn)`. The video starts once the page has loaded, and opening it is the first step of the timeline and of exported code. A `human.goto()` inside the callback works too, and shows the page loading.

Both exporters are **repeatable and interleavable** — they read the captured frames, they don't consume them. Want an mp4 for the landing page *and* a GIF for the README from the same recording? Just call both:

```ts
const rec = await human.record(fn);
await rec.toVideo('demo.mp4');
await rec.toGif('demo.gif', { width: 720 });
// No explicit cleanup needed for one-shot scripts — see below.
```

While the page scrolls, the scroll and the screenshots take turns. A screenshot is of the place the page was at when it was asked for, and one that the scroll overtakes would show everything in the wrong place, fixed headers included. So `human.scroll()`, and the scroll that brings a target into view, take fewer and longer steps while a video is recorded. They end where they would have and take no longer, and nothing changes with `{ video: false }`. A scroll that HumanJS does not do cannot take turns: with `page.mouse.wheel()`, or an animation of the page's own (`scroll-behavior: smooth`, a smooth-scrolling library), most of the frames on the way are still off.

In Chromium, a page that is as big as its window (`viewport: null`, or a browser you attached to) needs no turns: its frames are what the window shows, whatever scrolls it, and at whatever zoom. The screenshots you take in the flow stay out of them, though one of an element or with a `clip` can, rarely, leave a frame that is off. They show the blinking text caret too, which Playwright's screenshots hide.

A screenshot can fail on a page under load — a heavy animation or a font swap is enough. The recording carries on without that frame and holds its neighbour a moment longer, and the capture reports the total once, when it finishes:

```
humanjs capture: dropped 2 of 412 frames (page.screenshot: Protocol error (Page.captureScreenshot): Unable to capture screenshot). The recording is otherwise complete; set HUMANJS_DEBUG=1 to see each failure.
```

Set `HUMANJS_DEBUG=1` to print every failure in full as it happens. Ten in a row is treated differently: the capture stops and says the recording ends early, and an export with no frames at all still throws.

Captured frames live in a temp directory under `os.tmpdir()`. A picture identical to the one before it is not stored again, so a page that stands still costs nothing while it does. Cleanup is automatic: frames are deleted when the process exits, and if it was killed first (Ctrl-C, for one), the next recording on that machine deletes them. For long-running services, batch jobs, or anywhere you want predictable disk usage, release them proactively:

```ts
await rec.dispose();                  // explicit, idempotent
// or with TS ≥ 5.2 / Node ≥ 20.4:
await using rec = await human.record(fn);   // auto-disposes at scope exit
```

The same `Recording` exposes a **structured action timeline** of everything that happened during the callback:

```ts
await rec.toTimeline('session.json');   // → JSON on disk
const timeline = rec.timeline;          // → in-memory object
```

The shape (`Timeline` with `personality`, `seed`, `speed`, `durationMs`, and an `events` array of `{ type, params, tMs, durationMs }`, plus `inputValue` and `fieldValue` on captured `type`/`paste` events) is intended for observability pipelines, replay infrastructure, analytics, and debugger UIs. `toTimeline()` doesn't touch the browser context — call it before or after `toVideo()`, multiple times, in any order.

It holds what a replay needs to do the same again: the options you passed to `scroll` and `read`, the seed as you gave it (`42` and `'42'` are different sessions), and, when the personality is a blend, an extension or your own, all of its settings in `personalityProfile`.

#### Getting ffmpeg

`toVideo()` and `toGif()` run ffmpeg. They look for it in this order, when the export starts:

1. `FFMPEG_PATH`, the path of an ffmpeg binary;
2. [`ffmpeg-static`](https://www.npmjs.com/package/ffmpeg-static), if you install it next to this package: `pnpm add ffmpeg-static`. It downloads its binary from an install script, which pnpm does not run until you allow it with `pnpm approve-builds`;
3. `ffmpeg` on the `PATH`.

With none of them the export fails and says what to do. To find out before a long recording rather than after, `await resolveFfmpeg()` returns the binary that will be used, or throws the same error. Timelines and code exports never need it. [`@humanjs/recorder`](../recorder) and [`@humanjs/cli`](../cli) bring `ffmpeg-static` with them.

**Code export** — turn the same recording into runnable code:

```ts
await rec.toHumanJS('session.ts');         // standalone HumanJS script
await rec.toHumanJS('flow.ts', { flow: true }); // a flow for `npx @humanjs/cli run flow.ts`
await rec.toPlaywright('session.spec.ts'); // @playwright/test spec (humanized)
```

`toHumanJS()` emits a standalone script (`createHuman` + `human.*`); `toPlaywright()` emits a `@playwright/test` spec that drives the page through HumanJS, so the generated test runs humanized too. String selectors round-trip verbatim, and a `Locator` is written as the selector behind it (`internal:role=button[name="Save"i]`), which `page.locator()` takes. Both work on timeline-only recordings and are unaffected by `dispose()`.

`toPlaywright()` also derives the assertions it safely can from the recording — a `read` implies its target was visible (`toBeVisible`), and text entered into an empty field implies what the field held afterwards (`toHaveValue`), which may not be what was typed if the page reformats it — and leaves a `TODO` for outcome assertions (URL changed, text appeared) that can't be inferred from actions alone. It never fabricates assertions that might fail on a correct run.

A step that failed while you were recording, and that your script caught, is left out of the exported code as a comment: an optional cookie banner that wasn't there is not part of the flow.

Generated tests are built to *be tests*: they run `speed: process.env.CI ? 'instant' : '<recorded>'` (instant in CI, recorded feel locally) and drop recorded `sleep()` pauses (timing fidelity belongs in a demo, not a test — pass `toPlaywright(path, { keepSleeps: true })` to keep them). The test title comes from the recording's name (`human.record({ name })`) and is overridable with `{ title }`.

Two more options: `{ steps: true }` groups the actions into `test.step(...)` blocks (a new step per navigation) for collapsible sections in the HTML report and trace; `{ baseUrl: true }` rewrites same-origin `goto`s to relative paths and adds a note to set `use.baseURL` in your `playwright.config.ts` — so the same test runs against local / staging / prod.

### Replaying a timeline

`replayTimeline(page, timeline, options?)` runs a recorded `Timeline` against a live page, driving it through the same humanized primitives the exported test uses — without spawning a test runner. It runs each event in order, reports per-step status via `onStep`, and **stops at the first failure** (like a real test).

```ts
import { chromium, replayTimeline } from '@humanjs/playwright';

const page = await (await chromium.launch({ headless: false })).newPage();
const result = await replayTimeline(page, recording.timeline, {
  speed: 'human',
  onStep: ({ index, type, status }) => console.log(`${index} ${type}: ${status}`),
});

result.status; // 'pass' | 'fail'
result.failedIndex; // index of the failing step, when failed
result.skipped; // how many steps there was nothing to replay for
result.steps; // per-step { index, type, status, error?, reason? }
```

It moves the way the recording did: `personality`, `speed` and `seed` come from the timeline unless you pass them, and only then from the defaults (`'careful'`, `'human'`, no seed). `recordReplay` below does the same, and the timeline of the clip it returns says what it ran with.

**A step nobody performed is `'skipped'`, never `'pass'`**, with a `reason`: an input whose text was masked, a read recorded only as a word count, a step that had failed while recording, or an action type this version doesn't know. The run goes on, and `status` can still be `'pass'`, so look at `skipped` too if a replay is your check.

**Secrets.** To replay a masked input, name an environment variable in the step's params — `"params": { "target": "#password", "secret": "APP_PASSWORD" }`. The replay types its value, and exported code reads it through a `fromEnv('APP_PASSWORD')` helper. When the variable isn't set, that step fails and says which one it is.

A replay reads only the variables you name, and does not start when the timeline asks for another:

```ts
await replayTimeline(page, timeline, { secrets: ['APP_PASSWORD'] });
```

The timeline decides which page the text is typed into, so allow a variable for one whose steps you know. `timelineSecrets(timeline)` lists the ones it asks for.

**The page is yours**, and so is its size. `timeline.viewport` is the one the recording had, when it had one of its own: `browser.newPage({ viewport: timeline.viewport })`. Exported code does that by itself.

**Timelines from a file** go through `parseTimeline`, which checks them and says what is wrong and in which event, before a browser is involved:

```ts
import { readFile } from 'node:fs/promises';
import { parseTimeline } from '@humanjs/playwright';

const timeline = parseTimeline(JSON.parse(await readFile('session.json', 'utf8')));
```

It accepts what `toTimeline()` writes, now or in an earlier version, or a bare array of `{ type, params }` events you wrote yourself. It rejects unknown action types, missing or mistyped params, and files from a newer version of the format. A timeline drives a browser, with your session in it and with the paths in its `upload` steps, so read one from someone else before you replay it.

`assert` events are evaluated with plain Playwright APIs — there's no `@playwright/test` dependency — so they approximate `expect` (`toBeVisible` via `waitFor`, `toHaveText` via normalized text equality, `toHaveURL` via `page.url()`) without its auto-retry on text/url. Pass an `AbortSignal` via `{ signal }` to cancel a run; it rejects with an `AbortError`. The cursor is on by default so the replay is watchable. You own `page`'s lifecycle — `replayTimeline` doesn't close it. This is the engine behind the `@humanjs/generator` dashboard's **Run** button.

### Recording a replay to video / GIF

`recordReplay(page, timeline, options?)` replays a timeline **while capturing frames** and returns a `Recording` — the timeline twin of `human.record()` (which captures a live callback). Export the clean replayed flow with the same `toVideo()` / `toGif()`:

```ts
import { chromium, recordReplay } from '@humanjs/playwright';

const page = await (await chromium.launch({ headless: false })).newPage();
const clip = await recordReplay(page, recording.timeline, { fps: 30 });
await clip.toGif('demo.gif');
await clip.toVideo('demo.mp4');
await clip.dispose();
```

The humanized cursor is visible (the point is to show the motion). It returns the `Recording` even if the replay fails partway — the video stops there; verify with `replayTimeline` first for a clean take. It composes `replayTimeline`, the frame poller, and the same [ffmpeg](#getting-ffmpeg) assembly. This is the engine behind the generator's **Export .mp4 / .gif** buttons.

By default the actual typed/pasted text is captured into the timeline (and the exported code). Values typed into a password field are always masked, also while a "show password" toggle has it as plain text (through `autocomplete`), and so are fields the page declares as a one-time code or a card number, and any value whose field could not be inspected. A text that goes on into the next field, after a tab for instance, is masked whole if one of the fields is one of those. Set `captureInputs: false` to record none — exports then emit empty-string placeholders:

```ts
await human.record({ captureInputs: false }, fn);
```

> Captured input values land in the timeline JSON and any exported code — treat those artifacts with the same care as the values themselves. So do the URLs you pass to `goto`, whole: a user and password in one (`https://user:password@…`) or a token in its query are written down with it. Set `httpCredentials` on the browser context instead.

Four limits, by design: a raw `point(x, y)` has no selector, so it is emitted verbatim with a flag comment; reads driven by word-count or raw text emit a note instead of code; a `Locator` made from an iframe's `Frame` object (`frame.getByRole(…)`) has no selector that works from the page, so its step is marked `unresolved`, fails when replayed and is exported as a comment. `page.frameLocator(…)` has one, and works. An upload made in memory (`{ name, mimeType, buffer }`) is marked the same way, because the timeline has its name and not its contents.

**Quality presets** trade off file size, encoding time, and visual fidelity. The one a recording is made with (`'high'` unless you say otherwise) is also the one it is encoded with; pass `quality` to `toVideo()` to encode differently:

```ts
const rec = await human.record({ quality: 'fast' }, fn);
await rec.toVideo('draft.mp4');                       // encodes as 'fast'
await rec.toVideo('final.mp4', { quality: 'high' });  // same frames, better encode
// 'fast'     — JPEG q=85, CRF 23, preset fast            (iteration)
// 'standard' — JPEG q=90, CRF 20, preset fast            (balanced)
// 'high'     — JPEG q=95, CRF 18, preset slow, animation (DEFAULT)
// 'lossless' — PNG capture, CRF 12, preset veryslow      (archival)
```

Individual ffmpeg knobs (`crf`, `preset`, `tune`) can override the preset for fine-grained control.

**Timeline-only mode** — skip the capture overhead entirely when you only need the action timeline:

```ts
const rec = await human.record({ video: false }, async () => {
  await human.click('#login');
});
await rec.toTimeline('session.json');   // works
// rec.toVideo('demo.mp4')               // throws with a clear message
```

**Lifecycle notes**:

- Each session can produce **one** recording. `human.record()` throws if called twice on the same session — open a new context (and a new human) to record a separate clip.
- `Recording.toVideo()` / `Recording.toGif()` are repeatable and interleavable. Frames live until `rec.dispose()` (or `await using` goes out of scope, or the process exits).
- For a one-call API that owns the entire lifecycle (launch → record → close), use [`@humanjs/recorder`](../recorder)'s `record(options, fn)` instead.

Every recording is a regular plugin action — `beforeAction` and `afterAction` observe `{ type: 'record' }` exactly like `'click'` or `'scroll'`. A plugin that throws does not affect it: hooks observe, and an error in one is reported as a console warning, once per plugin and hook. See [Writing a plugin](https://github.com/totigm/humanjs/tree/main/packages/core#writing-a-plugin).

## Replacing a session on the same page

Speed and personality are fixed when a session is created. To change them, create another one on the same page and hand it the cursor:

```ts
const slow = await createHuman(page, { personality: 'careful' });
await slow.click('#menu');

const quick = await createHuman(page, {
  personality: 'fast',
  initialMousePosition: slow.cursorPosition,
});
```

The `cursorPosition` of a session is where it last left the cursor. Without it the first path of the new session starts from the top-left corner, and the cursor visibly jumps there.

## Use the browser you already have open

`openInMyBrowser()` opens a window in the browser you are using, with your logins and your extensions, and closes it at the end:

```ts
import { createHuman, openInMyBrowser } from '@humanjs/playwright';

const { page, close } = await openInMyBrowser();
try {
  const human = await createHuman(page);
  await human.goto('https://example.com');
} finally {
  await close();
}
```

Keep the `try … finally`. If your script ends before `close()`, because of an error or Ctrl-C, the window stays open and you have to close it yourself. `page.context().close()` and `browser.close()` close it too.

**What you do, the first time:** open `chrome://inspect/#remote-debugging` in your browser and tick the checkbox that lets programs connect to it. It stays ticked. **Every time something connects,** your browser asks for permission: choose Allow. HumanJS writes both steps to stderr when it is waiting for you, for up to two minutes each.

> **Whoever connects can reach your whole profile**: every tab, every site you are signed in to. Your browser does not offer a smaller permission than that. HumanJS keeps to its own window, but the code you run on that page acts as you, so be wary of pages that try to manipulate an agent. Untick the checkbox when you do not need it.

What to expect:

- **Your own tabs are left alone.** They are not read, changed or closed, their dialogs wait for you, and the visible cursor is only in our window. Closing it also closes the tabs that were opened from it, and nothing else: a tab of yours that you moved there stays.
- **A tab opened from a link with Cmd, Ctrl or Shift, or with a middle click, counts as yours**, also when your script did it, for example with `human.press('Mod+Enter')`. The browser does not say who opened it. So Playwright does not see that tab, and `close()` leaves it open, together with the window it is in.
- **The window opens in the profile you used last**, if you have several.
- **Playwright only knows about our pages.** `page.context().pages()` does not have your tabs, and what you set on that context, such as a route or `page.clock`, does not reach them. What belongs to the profile is shared: `page.context().clearCookies()` signs you out too.
- **Service workers are out of sight**, those of your extensions included: `context.serviceWorkers()` is empty, and routes and request events do not get what a service worker asks for.
- **Stopped at a breakpoint, your code holds up new tabs**: a link of yours that opens in a new tab waits until it runs again.
- **Downloads are saved where your browser always saves them**, and Playwright's `download` event does not happen.
- **The page has the size of the window**, not a fixed viewport.

It needs Chrome 144 or later, or a browser made from it, and Playwright 1.61 or later. Earlier versions of Playwright take over every tab when they connect, so they are refused.

| Option | Default | |
|---|---|---|
| `browser` | the one that accepts connections, or the only one open | Which browser to use, by the names below. |
| `cdpUrl` | | The address of a browser you started yourself with `--remote-debugging-port`. |
| `timeoutMs` | `120_000` | How long to wait for the checkbox, and then again for permission. |
| `onWaiting` | writes to stderr | Called with each thing you have to do, as text. |
| `cursor` | `true` | As in `createHuman`. |

| Browser | `browser` | |
|---|---|---|
| Google Chrome | `chrome`, `chrome-beta`, `chrome-dev`, `chrome-canary` | should work |
| Microsoft Edge | `edge` | should work |
| Brave | `brave` | should work |
| Arc, on macOS | `arc` | should work |
| Dia, on macOS | `dia` | should work |
| Vivaldi | `vivaldi` | should work |
| Opera | `opera` | should work |
| Chromium | `chromium` | should work |

"Should work" means that nobody has tried it by hand yet. Firefox and Safari do not offer this connection.

On Linux, a browser installed as a Snap or a Flatpak keeps its profile in another folder, so HumanJS says that it is not open. Start it yourself and pass `cdpUrl` instead. Nobody has tried this yet.

To open several windows and be asked for permission once, keep the connection:

```ts
import { connectToMyBrowser, createHuman } from '@humanjs/playwright';

const mine = await connectToMyBrowser({ browser: 'chrome' });

try {
  const first = await mine.openWindow();
  const second = await mine.openWindow();
  const human = await createHuman(second.page);
  await human.goto('https://example.com');
} finally {
  await mine.disconnect(); // closes both windows; your browser stays open
}
```

If you close one of the windows yourself, `mine.openWindow()` opens another.

## Using your own browser or a persistent profile

`createHuman(page)` wraps **any** Playwright `Page` — so reusing a saved login, your installed Chrome, or an already-running browser is just a matter of how you create that page. HumanJS adds nothing special here; these are standard Playwright entry points, collected so you don't have to hunt for them.

**Persistent profile** — keep cookies, local storage, and logins across runs. The first run signs in; later runs are already authenticated:

```ts
import { chromium, createHuman } from '@humanjs/playwright';

const context = await chromium.launchPersistentContext('./.humanjs-profile', {
  headless: false,
  channel: 'chrome', // optional: use installed Google Chrome instead of bundled Chromium
});
const page = context.pages()[0] ?? (await context.newPage());

const human = await createHuman(page, { personality: 'careful' });
// …drive the page; state persists in ./.humanjs-profile for next time
```

**Attach to an already-running browser** — drive a Chrome you started yourself, with all its existing tabs, extensions, and sessions. Launch Chrome with a debugging port first (`chrome --remote-debugging-port=9222`), then:

```ts
import { chromium, createHuman } from '@humanjs/playwright';

const browser = await chromium.connectOverCDP('http://localhost:9222');
const context = browser.contexts()[0];
const page = context.pages()[0] ?? (await context.newPage());

const human = await createHuman(page, { personality: 'careful' });
```

This takes the first tab that is there, and Playwright changes how every tab looks while it is connected. For a window of its own that leaves the others alone, pass the address to [`openInMyBrowser`](#use-the-browser-you-already-have-open) as `cdpUrl`.

> **Heads up:** a persistent profile or a connected real browser carries whatever you're signed into. Driving it means the automation can act with those sessions' privileges — keep that in mind for anything sensitive, and be wary of pages that try to manipulate an agent into actions while logged in.

## License

MIT
