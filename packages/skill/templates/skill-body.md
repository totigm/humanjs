# HumanJS — humanized Playwright automation

HumanJS wraps a Playwright `Page` so clicks, typing, scrolling, and reading happen at realistic human pace (curved mouse paths, typing rhythm, reading dwell). Use it for **AI agents**, **QA tests** where real-pace timing exposes bugs, and **demo/tutorial recordings**.

**Use this skill when** writing or editing browser automation, Playwright tests, or demo scripts that should behave like a real user — or when the user mentions HumanJS, `createHuman`, humanized clicks/typing, or recording a flow.

## Setup

`@humanjs/playwright` wraps an existing Playwright `Page` — it does not replace Playwright.

```ts
import { chromium, createHuman } from '@humanjs/playwright';

const browser = await chromium.launch();
const page = await browser.newPage();

const human = await createHuman(page, {
  personality: 'careful', // 'careful' | 'fast' | 'distracted' | 'precise'
  seed: 'session-42',     // optional — deterministic trajectories when set
  speed: 'human',         // 'human' (default) | 'fast' | 'instant'
});

await human.goto('https://your-app.com/login');
await human.type(page.getByLabel('Email'), 'user@example.com');
await human.click(page.getByRole('button', { name: 'Sign in' }));
```

`page` stays fully usable for assertions and anything HumanJS doesn't cover (`expect(page)…`, `page.locator(…)`).

## Selector strategy — prefer accessible names

A target is a Playwright `Locator` or a selector string. **Prefer accessible names and roles** over brittle CSS/XPath: they survive a redesign, and they are how a person finds things.

```ts
await human.click(page.getByRole('button', { name: 'Buy now' }));
await human.type(page.getByLabel('Card number'), '4242…');

// The same two as strings, for places that only take a string (MCP tools, timelines):
await human.click('role=button[name="Buy now"]');
await human.type('role=textbox[name="Card number"]', '4242…');

await human.click('button.checkout');          // CSS, when there is no accessible handle
```

**A bare name is not a selector.** Strings go to `page.locator()`, which reads anything without an engine prefix as CSS. `human.click('Buy now')` looks for a `<now>` element inside a `<Buy>` element and times out. Write `role=…`, `text=…`, or a `getBy…` locator.

Not sure what's on the page? `await human.outline()` returns the accessibility-tree outline (every element by ARIA role + accessible name, as YAML), a compact view of what's actionable. `- button "Buy now"` in it is `page.getByRole('button', { name: 'Buy now' })` in code. Pass a selector to scope it to a region. (Requires Playwright ≥ 1.49.)

## Personalities

```ts
await createHuman(page, { personality: 'careful' });    // slow, precise, few mistakes
await createHuman(page, { personality: 'fast' });       // quick but still natural
await createHuman(page, { personality: 'distracted' }); // scrolls back, retypes, hovers
await createHuman(page, { personality: 'precise' });    // minimal noise, smooth motion
```

Extend, override, or blend (the `Personality` type is exported and stable):

```ts
import { blend } from '@humanjs/playwright';

await createHuman(page, { personality: { extends: 'careful', typing: { typoProbability: 0.1 } } });
await createHuman(page, { personality: blend('careful', 'distracted', 0.3) });
```

To change personality or speed halfway, create another session and hand it the cursor: `createHuman(page, { personality: 'fast', initialMousePosition: human.cursorPosition })`.

## Determinism and CI

Set `seed` for reproducible runs (required for snapshot tests). Use `speed: 'instant'` in CI to bypass humanization and keep the suite fast.

In Playwright tests, prefer the `@humanjs/playwright/test` fixture — it provides a `human` already seeded from the test title and instant-in-CI / humanized-locally, so there's no `createHuman` boilerplate:

```ts
import { test, expect } from '@humanjs/playwright/test';

test('checkout flow', async ({ human, page }) => {
  await human.goto('/');
  await human.click(page.getByRole('button', { name: 'Buy now' }));
  await expect(page).toHaveURL(/checkout/);
});
```

Override per file or project with `test.use({ humanOptions: { personality: 'distracted' } })`. The explicit form still works when you want full control:

```ts
import { test, expect } from '@playwright/test';
import { createHuman } from '@humanjs/playwright';

test('checkout flow', async ({ page }) => {
  const human = await createHuman(page, {
    seed: test.info().title,
    speed: process.env.CI ? 'instant' : 'human',
  });
  await human.goto('/');
  await expect(page).toHaveURL(/checkout/);
});
```

`'instant'` uses Playwright's native methods (no curved paths or per-key timing) so tests stay quick; local runs get the full human treatment for catching real-pace bugs. An action ends in the same place at every speed.

The fixture also reports a target that moved while the cursor was on its way: a layout shift that makes real users click the wrong thing. Outside the fixture, add the plugin: `plugins: [targetShiftReporter(console.warn)]`. Plugins observe; they do not change an action.

## Primitives

Await all of them. A target is a selector string or a Playwright `Locator`; the clicks, `move` and `drag` also accept a `{ x, y }` Point.

| Call | Behavior |
|---|---|
| `human.goto(url)` | Navigate. |
| `human.click(target)` | Hover → micro-move → click. Occasional near-miss + recovery. |
| `human.rightClick(target)` | Context-menu click. |
| `human.doubleClick(target)` | Same motion as click; double-click dispatch. |
| `human.hover(target)` | Hover and settle (no click). |
| `human.move(target)` | Positional move, no dwell. |
| `human.drag(from, to)` | Humanized drag. Scrolls to a drop target that is off screen. |
| `human.type(target, value)` | Click to focus, then realistic typing rhythm (+ optional typos/backspace). **Adds to what the field holds.** |
| `human.paste(target, value)` | Cmd-V style insert, no per-char timing. Adds as well. |
| `human.clear(target)` | Wipe a field — select-all + delete. Use before `type` to replace a value. |
| `human.check(target)` / `human.uncheck(target)` | Tick/untick a checkbox or radio — clicks only if the state needs to change. |
| `human.selectOption(target, values)` | Choose option(s) in a native `<select>` (cursor moves to it, then sets the value). |
| `human.selectText(target, options?)` | Highlight text inside an element (cursor moves to it, then selects). Selects all of it by default; pass `{ text }` to select just that substring. |
| `human.upload(target, files)` | Attach file(s) to a file input (no OS dialog). |
| `human.press(key)` | Single key (`'Tab'`) or chord (`'Mod+S'` — `Mod` = Meta on macOS, Control elsewhere). |
| `human.read(target)` | Dwell based on word count. Also takes `{ text }` or `{ words }`; the option `kind: 'code'` or `'scan'` changes the pace. |
| `human.scroll('natural')` | Humanized scroll; also `'top'`, `'end'`, `{ by }`, `{ to }` or an element. Options: `within` a scrollable container, `axis: 'x'`, `block`. |
| `human.sleep(ms)` | Pause (also exported standalone as `sleep`). |
| `human.outline(target?)` / `human.pageText()` | What is on the page: the accessibility outline, or its visible text. |
| `human.emulateMedia(options)` | Render under `reducedMotion`, `colorScheme`, `forcedColors` or print. Set it before `goto`. |

Navigation and waiting forward to Playwright: `reload`, `goBack`, `goForward`, `waitForURL`, `waitForLoadState`, `url` (the only one that is not async), `title`, `setViewportSize`, `screenshot`, `content`, `pdf`.

### Filling in fields

```ts
await human.clear(page.getByLabel('Name')); // `type` alone would add to "Ana"
await human.type(page.getByLabel('Name'), 'Ada Lovelace');

await human.type(page.getByLabel('Check-in'), '2026-02-02'); // date, time, month, week and color
await human.type(page.getByLabel('Search'), 'shoes\n'); // \n presses Enter
```

- Date, time, month, week and color inputs take the value as HTML writes it, whatever the page displays.
- `\t` is the Tab key, so the rest of the text goes into the next field. Use one `type` per field instead.

### When an action fails

A covered, disabled, missing or ambiguous target fails with Playwright's own error, the same in `'human'` and `'instant'`. The message names the cause: close the banner, wait for the button, or narrow the selector. Do not work around it with coordinates or `page.evaluate`: someone using the page could not have done it either.

There is no need to scroll before an action: it brings its target into view, inside panels and lists too. Only `read` stays where it is, unless you pass `{ scrollIntoView: true }`.

### Touch

On a context created with `hasTouch: true`, such as a Playwright device, the same script is driven with a finger: `click` taps, `scroll` swipes. `hover` and `move` reach nothing there, as on a phone. `pointer: 'mouse'` keeps the cursor.

```ts
import { devices } from 'playwright';

const context = await browser.newContext({ ...devices['Pixel 7'] });
const human = await createHuman(await context.newPage()); // human.pointer === 'touch'
```

## Recording and code export

Record a session and export it several ways:

```ts
const rec = await human.record(async () => {
  await human.goto('https://your-app.com/checkout');
  await human.type('role=textbox[name="Email"]', 'user@example.com');
  await human.click('role=button[name="Buy now"]');
});

await rec.toVideo('checkout.mp4');          // mp4 / webm
await rec.toGif('checkout.gif');            // animated gif
await rec.toTimeline('checkout.json');      // structured JSON timeline
await rec.toHumanJS('checkout.ts');         // runnable HumanJS script
await rec.toPlaywright('checkout.spec.ts'); // @playwright/test spec (humanized)
await rec.save('checkout.webm');            // any of them, picked by the extension
```

`human.record()` works once per session. To start on a page, pass it as `human.record({ url }, fn)`: it opens before the video starts, and is the first step of the exports.

**Video and GIF need ffmpeg**, which `@humanjs/playwright` does not install: `npm install ffmpeg-static` (with pnpm, also `pnpm approve-builds`), an `ffmpeg` on the `PATH`, or `FFMPEG_PATH`. `await resolveFfmpeg()` finds out before a long recording instead of after it. `@humanjs/recorder` and `@humanjs/cli` bring their own. The other formats need nothing.

Or one call that owns the browser lifecycle (`@humanjs/recorder`):

```ts
import { record } from '@humanjs/recorder';

await record({ output: 'demo.mp4', name: 'checkout flow' }, async (human) => {
  await human.goto('https://your-app.com/checkout');
  await human.click('role=button[name="Buy now"]');
});
```

Replay a recorded timeline against a live page, as a check or to film a clean take:

```ts
import { recordReplay, replayTimeline } from '@humanjs/playwright';

const result = await replayTimeline(page, rec.timeline); // stops at the first failure
console.log(result.status, result.skipped, result.steps);

const clip = await recordReplay(page, rec.timeline);     // the same run, with frames
await clip.toGif('checkout.gif');
```

- **A step can be `'skipped'`** when there is nothing to replay, such as a masked password, and `status` can still be `'pass'`. Check `skipped` too when a replay is your test.
- Personality, speed and seed come from the timeline. The page is yours: `browser.newPage({ viewport: timeline.viewport })` gives it the recorded size.
- A timeline from a file goes through `parseTimeline(JSON.parse(text))`, which says what is wrong with it.

`toPlaywright()` generates a real test: it runs `speed: process.env.CI ? 'instant' : …`, drops recorded `sleep()` pauses by default (`{ keepSleeps: true }` to keep them), and derives safe assertions (`toBeVisible` from reads, `toHaveValue` from text typed into an empty field). Add the assertion that matters, the outcome of the flow, by hand.

**Captured inputs / passwords:** typed values are recorded into the timeline and code exports by default so generated scripts are runnable, **except passwords, one-time codes and card numbers**, which are masked by the field's `type` and `autocomplete`, and whenever the field could not be inspected. `captureInputs: false` on `record()` captures no input values at all.

Never write a real secret into an exported file. Name an environment variable in the step, `"params": { "target": "#password", "secret": "APP_PASSWORD" }`, and allow it when replaying: `replayTimeline(page, timeline, { secrets: ['APP_PASSWORD'] })`. Exported code reads it through a `fromEnv('APP_PASSWORD')` helper.

## In the browser the user already has open

Only when the user asks for it: **what runs there acts with their accounts**, on every site they are signed in to. It gets a window of its own in their browser (Chrome, or one made from it: Dia, Arc, Brave, Edge), leaves their tabs alone, and closes that window at the end.

```ts
import { createHuman, openInMyBrowser } from '@humanjs/playwright'; // needs Playwright 1.61

const { page, close } = await openInMyBrowser(); // or { browser: 'dia' }
const human = await createHuman(page);
await human.goto('https://your-app.com/dashboard');
await close();
```

`record({ myBrowser: true }, fn)` of `@humanjs/recorder` does the same for a recording, and `--my-browser` for the commands below, except `check`.

- **The user has two things to do, and you cannot do them:** once, tick the checkbox at `chrome://inspect/#remote-debugging`; and each time something connects, choose Allow in the browser. The steps are written to stderr while it waits, so pass them on.
- Always `close()`, also when the flow fails (`try … finally`), or the window stays there.
- The page has the size of the window, so do not set a viewport. `page.context()` is their profile: `clearCookies()` signs them out.
- For a test, a CI run or anything that needs a clean start, launch a browser instead.

## From the command line

`@humanjs/cli` does the common jobs without a project. It is `npx @humanjs/cli`; `npx humanjs` is an unrelated package.

```bash
npx @humanjs/cli demo https://your-app.com --record tour.gif   # tour a page the way a person skims it
npx @humanjs/cli run flow.ts --record login.spec.ts            # run a flow: export default async (human) => { … }
npx @humanjs/cli replay flow.json --headless                   # a timeline as a CI check; exits 1 on failure
npx @humanjs/cli check https://your-app.com                    # screenshots in dark mode, forced colors, reduced motion
```

## Not in scope — do not frame HumanJS this way

HumanJS is for legitimate automation, QA, and demos. It is **not** a stealth tool and will not defeat sophisticated bot detection. Never write code, comments, or copy that positions it for: captcha solving/bypass, fingerprint masking, proxy rotation, or "undetectable" automation. If asked for those, decline — they are explicit non-goals.
