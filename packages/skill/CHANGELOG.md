# @humanjs/skill

## 0.3.0

### Minor Changes

- f765bcf: Node 22 or newer is required.
  
  The packages used to claim Node 20, which reached the end of its life in April 2026 and which nothing here was tested on. Node 22 is what the tests run on.
- f765bcf: These packages are programs, and no longer offer an entry point to import.
  
  `import '@humanjs/mcp'` had nothing to give and started the server; the generator and the skill installer ran too. Run them as before: `npx @humanjs/mcp`, `npx @humanjs/generator <url>`, `npx @humanjs/skill`.
  
  They are also smaller. The CommonJS copy of each is gone, and `@humanjs/mcp` no longer installs `@humanjs/recorder`, which it did not use.
- f4b3d24: The skill covers what the library does now, so an agent does not have to guess it.
  
  - **Fields:** `type` and `paste` add to what is there, and `clear` goes first to replace it. How to fill in date, time, month, week and color fields, and what a line break and a tab do.
  - **Failures:** a covered, disabled, missing or ambiguous target fails with the cause in the message, and what to do about each instead of clicking on coordinates. Actions scroll to their target by themselves.
  - **Touch** contexts, and the options of `scroll` and `read`.
  - **Recordings:** where ffmpeg comes from, `rec.save()`, starting on a page with `{ url }`, and one recording per session.
  - **Replays:** skipped steps, timelines from a file, and the size of the page.
  - **Secrets:** which fields are masked, and how a step takes its text from an environment variable. It used to suggest editing the exported file.
  - **The command line:** `demo`, `run`, `replay` and `check`.
  
  The examples that created a session without `await` are fixed.
  
  **Run the installer again to get it:** `npx @humanjs/skill`, with the same flags as the first time.
- 96711a7: The skill now teaches selectors that work.
  
  Its examples used bare names, like `human.click('Buy now')`, described as "resolved by accessible name". Nothing resolves them: strings go to `page.locator()`, which reads that one as CSS and times out. So an agent that followed the skill wrote code that could not run. The examples now use `page.getByRole(…)` and `page.getByLabel(…)`, or `'role=button[name="Buy now"]'` where only a string fits, and the skill says why a bare name fails.
  
  It also covers replaying a recorded timeline, media emulation, the page outline, and the navigation methods.
  
  **Run the installer again to get it:** `npx @humanjs/skill`, with the same flags as the first time.

### Patch Changes

- 40f0c28: Built with tsdown instead of tsup, which is no longer maintained. Same files, same exports and same types. `@humanjs/playwright/test` now imports the main entry instead of sharing an internal chunk with it.
- ffb67f7: Rebuild the installer against `@clack/prompts` 1.9.
  
  The prompt library is bundled into the published file, so a release is the only way the update reaches `npx @humanjs/skill`. No behavior change: both the interactive picker and the flag-driven install were run against the rebuilt bundle.
- 57307b3: Passwords stay out of recordings in the cases that slipped through.
  
  `human.record()` decided whether a field was a password before the action ran, and recorded the value anyway when it could not tell within a second. A password field that took longer to appear had its value written to the timeline and to exported code. The decision is now made with the field found and focused, right before the text goes in. It also recognises a field reached through its label, and one a "show password" toggle has turned into plain text when the page declares `autocomplete="current-password"` or `"new-password"`. When the field cannot be inspected, the value is left out.
  
  The text is also followed to the end. `human.type('#user', 'ada\tsecret')` goes on into the next field, and a page can move the focus by itself, on Enter or once a field is full. If any of the fields it went into holds a password, none of the text is recorded.
  
  Fields declared as a one-time code or a card number (`autocomplete="one-time-code"`, `"cc-number"`, `"cc-csc"`) are masked as well. An exported flow that fills one now has a blank to complete, as it has for a password.
  
  In the generator, a field that was ever a password stays masked after such a toggle, and so does the field a page puts in its place to show it. The same fields are masked by `autocomplete`, and tabbing through a masked value in the dashboard no longer turns it into an empty one.
  
  If you have committed a timeline or a spec recorded against a login form, check it for the password, and for the text of a step that typed a user name and a password in one go.
- 96711a7: The installer refuses an option it does not know, with the list of the ones it takes, before it writes anything. When one of several tools cannot be installed, the others still are: it lists the files it wrote, says which tool failed and why, and exits 1.
- 96711a7: Updating the HumanJS block in `AGENTS.md` replaces that block and nothing else. The block goes from a start marker to the end marker that belongs to it, each on a line of its own: text after a start marker whose end was removed by hand is kept, and so is a sentence that mentions the markers.

## 0.2.1

### Patch Changes

- 13ca334: Add `human.selectText(target, options?)` — highlight text inside an element. The cursor moves to the element (humanized), then the text is selected — the "select this" gesture before copying, replacing, or triggering a highlight menu. Selects the element's whole text by default; pass `{ text }` to select just that substring, located inside the element whitespace-tolerantly and mapped to exact offsets (first match, falling back to the whole element if not found) — so it's reproduced by the text itself, not brittle coordinates. In `speed: 'instant'` the cursor motion is skipped; the selection is still applied.

  Mirrored as the **`human_selectText`** MCP tool (with the optional `text` arg), rendered by the recorder code generators (`toPlaywright` / `toHumanJS`), documented in the `@humanjs/skill` primitives table, and backed by a new `'selectText'` `KnownActionType` in `@humanjs/core`. `@humanjs/generator` captures the gesture too: highlighting an element's whole text records a plain `selectText`, and highlighting part of it records `selectText(target, { text })` with the exact substring.

## 0.2.0

### Minor Changes

- 7380437: Add a `--global` / `-g` flag to install the skill for every project instead of the current one. Claude Code goes to `~/.claude/skills/humanjs/SKILL.md` and Codex to `~/.codex/AGENTS.md` (merged in place, never clobbered). Cursor has no global rules file, so it's skipped with guidance to install per-project or paste into Cursor's user-rules settings. Combine with target flags (e.g. `npx @humanjs/skill -g --claude`) or run `npx @humanjs/skill --global` to pick interactively.

### Patch Changes

- a0a11c4: Add form-interaction primitives so real flows (forms, checkout, settings) stay fully humanized instead of dropping back to raw Playwright:

  - **`human.doubleClick(target)`** — same humanized approach as `click()`, double-click dispatch.
  - **`human.check(target)` / `human.uncheck(target)`** — tick/untick a checkbox or radio; clicks only when the state needs to change (a real user doesn't re-click an already-ticked box), and verifies the result.
  - **`human.selectOption(target, values)`** — choose option(s) in a native `<select>`; the cursor moves to the dropdown, then the value is set (firing `input`/`change`).
  - **`human.upload(target, files)`** — attach file(s) to a file input; the cursor moves to the control, then files are set directly (never opens the OS dialog).

  Each is mirrored as an MCP tool (`human_doubleClick`, `human_check`, `human_uncheck`, `human_selectOption`, `human_upload`), exported by the recorder's code generators (`toPlaywright` / `toHumanJS`), and documented in the `@humanjs/skill` primitives reference. `@humanjs/core` gains the matching `KnownActionType` entries so plugins can observe them.

  `human_upload` confines reads to `HUMANJS_UPLOAD_DIR` (default: the server's working dir) and accepts a basename only — `../`, subdirectories, and absolute paths are rejected — so a prompt-injected filename can't read and exfiltrate arbitrary local files to a web form (same path-safety model as the output tools).

- 910260f: Add `human.clear(target)` — clears a text field (input / textarea / contenteditable) with a real humanized keyboard gesture: click to focus, **select-all**, a beat, then **delete**, firing the `input` events the page expects. Pair it with `type()` to replace an existing value rather than append to it. In `speed: 'instant'` it delegates to Playwright's native `locator.clear()`.

  Mirrored as the **`human_clear`** MCP tool, exported by the recorder code generators (`toPlaywright` / `toHumanJS`), documented in the `@humanjs/skill` primitives table, and backed by a new `'clear'` `KnownActionType` in `@humanjs/core`.

- 8857b00: Ship the MIT `LICENSE` file inside every package tarball. Each package listed `LICENSE` in its `files` array but had no license file in its own directory, so published tarballs omitted it — this adds the file to each package. Also broadens every package's npm keywords for discoverability.

  Tooling (not published): a `check:exports` task runs `publint --strict` on every package in CI, validating the published exports map, `files`, and type fields against the packed output (warnings fail the check).

- 4757040: Add page perception for AI agents: `human.outline(target?)` returns the page's accessibility-tree outline (every interactive element and landmark by ARIA role + accessible name, as compact YAML — Playwright's `ariaSnapshot`). It's the token-efficient way for an agent to see what's actionable and pick a selector: the names map directly to `getByRole` / accessible-name selectors, which HumanJS already favors. Pass a `target` to scope it to a region.

  Exposed over MCP as **`human_outline`** (inspection tool, alongside `human_page_text` / `human_get_html`), and documented in the `@humanjs/skill` selector-strategy guide.

  `@humanjs/playwright`'s `playwright` peer dependency floor moves from `>=1.40.0` to `>=1.49.0` — the version where `ariaSnapshot` landed.

- 54b3c65: Add a Playwright Test fixture at the `@humanjs/playwright/test` subpath. It extends `@playwright/test`'s `test` with a ready-to-use `human` fixture — bound to the test's `page`, seeded from the test title (deterministic per test), and instant in CI / humanized locally — so specs skip the `createHuman` boilerplate:

  ```ts
  import { test, expect } from "@humanjs/playwright/test";

  test("checkout", async ({ human, page }) => {
    await human.goto("/cart");
    await human.click("Checkout");
    await expect(page).toHaveURL(/success/);
  });
  ```

  Customize per file or project via `test.use({ humanOptions: { … } })`. `@playwright/test` is an optional peer dependency (only needed for this subpath; the package root is unaffected).

  The recorder's `toPlaywright()` code export now generates specs that use this fixture — `import { test, expect } from '@humanjs/playwright/test'` plus `test.use({ humanOptions: … })` carrying the recorded personality/seed/speed — instead of a per-test `createHuman` call. (`toHumanJS()`, the standalone script export, is unchanged.)

## 0.1.0

### Minor Changes

- c290b44: Initial release of `@humanjs/skill` — a one-command installer that teaches AI coding assistants to write humanized HumanJS automation.

  `npx @humanjs/skill` drops the HumanJS skill into your project for **Claude Code** (`.claude/skills/humanjs/SKILL.md`), **Cursor** (`.cursor/rules/humanjs.mdc`), and/or **Codex** (root `AGENTS.md`, merged in place via markers — never clobbered). With no flags it prompts which tools to set up; `--claude` / `--cursor` / `--codex` / `--all` pick non-interactively (and CI / non-TTY use requires flags rather than hanging on a prompt).

  Distinct from `@humanjs/mcp`: the MCP server lets an agent _drive_ a humanized browser; this skill teaches a coding agent to _write_ HumanJS code.
