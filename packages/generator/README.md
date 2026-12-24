# @humanjs/generator

<p>
  <a href="https://www.npmjs.com/package/@humanjs/generator"><img alt="npm" src="https://img.shields.io/npm/v/@humanjs/generator"></a>
  <a href="https://www.npmjs.com/package/@humanjs/generator"><img alt="downloads" src="https://img.shields.io/npm/dt/@humanjs/generator"></a>
  <a href="https://github.com/totigm/humanjs"><img alt="GitHub" src="https://img.shields.io/badge/GitHub-totigm%2Fhumanjs-181717?logo=github"></a>
  <a href="https://github.com/totigm/humanjs/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/totigm/humanjs/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/totigm/humanjs/blob/main/LICENSE"><img alt="license" src="https://img.shields.io/npm/l/@humanjs/generator"></a>
  <a href="https://humanjs.dev"><img alt="website" src="https://img.shields.io/badge/website-humanjs.dev-emerald"></a>
</p>

Visual recorder for [HumanJS](https://humanjs.dev) — record your clicks in a real browser and export a clean, **humanized** Playwright test.

```bash
npx @humanjs/generator https://your-app.com
```

It launches a real Chromium window and a local dashboard. You click through your flow; the dashboard shows a live, editable timeline next to a syntax-highlighted code preview. Curate the steps, pick a personality, and export a ready-to-commit `.spec.ts` that drives the page through HumanJS — so the generated test runs with humanized motion, not robotic jumps.

> **Audience:** AI agent builders, QA engineers, and demo/tutorial creators. HumanJS is **not** a scraping, captcha-bypass, or "undetectable automation" tool — see the [non-goals](https://humanjs.dev).

## How it works

1. `npx @humanjs/generator <url>` opens a real Chromium window at your URL and a local dashboard in your browser. The dashboard opens with the link printed in the terminal, which is different on every run.
2. Interact with the site in the Chromium window — clicks, typing, scrolling, drag, navigation. Each action streams into the dashboard as a step, captured with a robust, role-first selector.
3. Curate the timeline in the editor (below), pick a personality, and watch the generated test update live.
4. Hit **Run** to replay the recording in a fresh window and see each step go green or red — verify it passes before you ship it.
5. Hit **Export** to write a `.spec.ts` (a `@humanjs/playwright/test` spec) or a standalone `.ts` script to your working directory — or an **`.mp4` / `.gif`** of the clean replayed flow for a demo or tutorial.

Closing the Chromium window ends the recording, not the session: you can still edit, run and export from the dashboard. Press Ctrl+C in the terminal when you are done. Nothing is saved until you export.

## What becomes a step

The recorder keeps what you did, not every event it caused:

- **Typing** is one step per field, holding what the field ended up with, however many pauses and corrections it took. A field that already had text is cleared first. A field the page empties as you go, as one does that makes a tag of each word, gets a step each time. A paste is a `paste`, and so is text with a tab, or with a line you did not start with Enter alone: typing those would press the keys.
- **Clicks** go to what you pressed, or to the button, link or control around it, also when the page reacts before you let go: a menu that opens under the pointer, a suggestion that goes away. Two quick ones are a `doubleClick`. Clicks the browser or the page makes up (Enter on a button, a label's second click) are not recorded twice, and a checkbox is a `check` or an `uncheck`.
- **Keys** are recorded when they do something other than text: shortcuts, Tab and Shift+Tab, the arrows in a list of suggestions, letters that find an item in a menu.
- **Scrolling** a panel is recorded inside that panel, not on the page.
- **Dragging** a slider or drawing on a canvas records where the pointer went.
- **Web components** are recorded like the rest of the page, as long as their shadow root is open.

Some steps are recorded and cannot be replayed yet. The dashboard says why on each, a run leaves them out, and the export writes them under a comment:

- Anything in an iframe or another tab.
- A click with Ctrl, Cmd, Shift or Alt held. No HumanJS action holds a key while it clicks.
- An upload, until you type the path of each file: a page never says where the file you picked is.
- A date, time, month, week or color field. `human.type()` cannot set them, so the step holds the value for `page.locator(...).fill()`.

## The editor

- **Reorder** by dragging a step's handle — the rest slide out of the way.
- **Delete** junk steps, **relabel** any step (the label becomes a comment), and **edit captured values**.
- **Pick a selector** per step from the ranked candidates (role + accessible name → label → text → test id → `#id` → CSS → XPath), and one for each end of a drag. Selectors that find only that element come first.
- **Add assertions** by pointing at a step: `toBeVisible`, `toHaveText`, or `toHaveURL`.
- **Mark a field secret** so the exported code reads its value from an environment variable instead of carrying it. An unset variable fails by name on the line that needs it.
- **Switch personality** (`careful` / `fast` / `distracted` / `precise`) — the same recording, re-shaped, no re-recording.
- **Run / verify** — replay the curated recording in a fresh window; each step shows a live pass/fail badge and an overall result banner, stopping at the first failure. A step with nothing to replay, such as a masked password, shows as skipped; mark it as a secret and set the variable before starting the generator to have it typed. Cancellable, and it never re-records itself.
- **Export video** — `.mp4` / `.gif` of the clean replayed flow (no fumbles or pauses), with the humanized cursor visible — for demos, tutorials, and side-by-side clips.

## Output

A fixture-based spec that runs humanized locally and instant in CI:

```ts
import { expect, test } from '@humanjs/playwright/test';

test.use({ humanOptions: {
    personality: 'careful',
    speed: process.env.CI ? 'instant' : 'human',
  } });

test('recorded session', async ({ human, page }) => {
  await human.goto('https://your-app.com/');
  await human.click('role=link[name="Sign in"]');
  await human.type('role=textbox[name="Email"]', 'user@example.com');
  await expect(page.locator('role=textbox[name="Email"]')).toHaveValue('user@example.com');
  await human.click('role=button[name="Continue"]');

  // TODO: add assertions for the outcome of this flow, e.g.:
  //   await expect(page).toHaveURL(/dashboard/);
  //   await expect(page.getByText('Welcome back')).toBeVisible();
});
```

Export as `.spec.ts` / `.test.ts` for the spec above, or `.ts` for a standalone HumanJS script.

## How it differs from Playwright Codegen

- **Humanized output** — generated tests use HumanJS primitives (curved clicks, typing rhythm, reading dwell), not raw Playwright calls.
- **Personality switcher** — the same recording exports as `careful`, `fast`, `distracted`, or `precise` without re-recording.
- **Edit before export** — delete junk, reorder, relabel, fix captured text, pick selectors, add assertions (Codegen has no editor).
- **Selector quality** — prefers ARIA role + accessible name, then label / text / test id, before falling back to CSS or XPath.

## Requirements

- Node.js ≥ 22.
- The Playwright Chromium browser. If you don't have it yet: `npx playwright install chromium`.

## Honest limits

- Records in a real browser (no iframe), so it works on sites that block framing — but it does not, and will not, defeat bot detection, fingerprinting, or captchas.
- The local dashboard binds to `127.0.0.1` only, and its data goes only to a page opened with the link of that run. Anyone with that link and access to your machine can see what you recorded, so treat it like the recording.
- A recording holds up to 2,000 steps, and 10 million characters in all. The terminal and the dashboard say when it is full.
- Password fields are masked, also after a "show password" toggle, and so are fields the page declares as a one-time code or a card number (`autocomplete`) or draws dots over. A page can show a password in a way that says nothing of the sort, such as a different field somewhere else, so look through the steps of a login before you share them. Use the secret-field toggle to wire masked fields, or anything else, to environment variables.

- What happens inside a closed shadow root cannot be seen from the page, so it is not recorded.
- A rich text editor is recorded as text. The formatting you give it is not.

See [`ROADMAP.md`](./ROADMAP.md) for what's next (inserting and re-recording steps mid-timeline).

## License

MIT
