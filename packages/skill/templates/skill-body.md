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
createHuman(page, { personality: 'careful' });    // slow, precise, few mistakes
createHuman(page, { personality: 'fast' });       // quick but still natural
createHuman(page, { personality: 'distracted' }); // scrolls back, retypes, hovers
createHuman(page, { personality: 'precise' });    // minimal noise, smooth motion
```

Extend, override, or blend (the `Personality` type is exported and stable):

```ts
import { blend } from '@humanjs/playwright';

createHuman(page, { personality: { extends: 'careful', typing: { typoProbability: 0.1 } } });
createHuman(page, { personality: blend('careful', 'distracted', 0.3) });
```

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

`'instant'` uses Playwright's native methods (no curved paths or per-key timing) so tests stay quick; local runs get the full human treatment for catching real-pace bugs.

## Primitives

All await; selectors are strings or Playwright `Locator`s (`move`/`drag` also accept a `{ x, y }` Point).

| Call | Behavior |
|---|---|
| `human.goto(url)` | Navigate. |
| `human.click(target)` | Hover → micro-move → click. Occasional near-miss + recovery. |
| `human.rightClick(target)` | Context-menu click. |
| `human.doubleClick(target)` | Same motion as click; double-click dispatch. |
| `human.hover(target)` | Hover and settle (no click). |
| `human.move(target)` | Positional move, no dwell. |
| `human.drag(from, to)` | Humanized drag; endpoints are selector / Locator / Point. |
| `human.type(target, value)` | Click to focus, then realistic typing rhythm (+ optional typos/backspace). |
| `human.paste(target, value)` | Cmd-V style insert — no per-char timing. |
| `human.clear(target)` | Wipe a field — select-all + delete. Use before `type` to replace a value. |
| `human.check(target)` / `human.uncheck(target)` | Tick/untick a checkbox or radio — clicks only if the state needs to change. |
| `human.selectOption(target, values)` | Choose option(s) in a native `<select>` (cursor moves to it, then sets the value). |
| `human.selectText(target, options?)` | Highlight text inside an element (cursor moves to it, then selects). Selects all of it by default; pass `{ text }` to select just that substring. |
| `human.upload(target, files)` | Attach file(s) to a file input (no OS dialog). |
| `human.press(key)` | Single key (`'Tab'`) or chord (`'Mod+S'` — `Mod` = Meta on macOS, Control elsewhere). |
| `human.read(target)` | Dwell based on word count. |
| `human.scroll('natural')` | Humanized scroll; also `{ by }` / `{ to }` / a selector. |
| `human.sleep(ms)` | Pause (also exported standalone as `sleep`). |
| `human.outline(target?)` / `human.pageText()` | What is on the page: the accessibility outline, or its visible text. |
| `human.emulateMedia(options)` | Render under `reducedMotion`, `colorScheme`, `forcedColors` or print. Set it before `goto`. |

Navigation and waiting forward to Playwright: `reload`, `goBack`, `goForward`, `waitForURL`, `waitForLoadState`, `url`, `title`, `setViewportSize`, `screenshot`, `content`, `pdf`.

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
```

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
console.log(result.status, result.steps);

const clip = await recordReplay(page, rec.timeline);     // the same run, with frames
await clip.toGif('checkout.gif');
```

`toPlaywright()` generates a real test: it runs `speed: process.env.CI ? 'instant' : …`, drops recorded `sleep()` pauses by default (`{ keepSleeps: true }` to keep them), and derives safe assertions (`toBeVisible` from reads, `toHaveValue` from captured inputs).

**Captured inputs / passwords:** typed values are recorded into the timeline and code exports by default so generated scripts are runnable, **except passwords, one-time codes and card numbers, which are always masked** (by the field's `type` and `autocomplete`). Don't hand-edit a real secret back into an exported file — read it from an env var (`process.env.APP_PASSWORD`) instead. Set `captureInputs: false` on `record()` to capture no input values at all.

## Not in scope — do not frame HumanJS this way

HumanJS is for legitimate automation, QA, and demos. It is **not** a stealth tool and will not defeat sophisticated bot detection. Never write code, comments, or copy that positions it for: captcha solving/bypass, fingerprint masking, proxy rotation, or "undetectable" automation. If asked for those, decline — they are explicit non-goals.
