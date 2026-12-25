# @humanjs/mcp

## 0.6.0

### Minor Changes

- 32127ca: The agent can reach only the files you set aside for it. Some setups need a change:
  
  - **`human_upload` needs `HUMANJS_UPLOAD_DIR`.** It used to default to the server's working directory, which is usually your home or project folder. Set it to a folder that holds only files meant for uploading; without it, the tool explains how. It takes regular files inside that folder, after following symlinks.
  - **Existing files are not replaced** by `human_screenshot` and `human_stop_recording` unless the call passes `overwrite: true`. Then the old file stays until the new one is complete.
  - **Names are plain and visible**: no path components, nothing starting with a dot. A screenshot's name must end in `.png`, `.jpg` or `.jpeg`, and the image is saved in that format.
  - **`human_goto` opens `http`, `https` and `about:blank`.** For local HTML files, set `HUMANJS_ALLOW_FILE_URLS=true` or serve them over http.
  - **`human_enable_persistence` takes a profile name** (`profile: "work"`), not a folder. Profiles live under `~/.humanjs`. To use a specific folder, set `HUMANJS_USER_DATA_DIR`.
- 0b6dff3: Actions fail in seconds, not half a minute, and tell the agent when the page moved under them.
  
  With `@humanjs/playwright`'s actions now committing through Playwright's actionability checks, a click on a target behind a cookie banner fails instead of reporting success. In the MCP server that failure took Playwright's default 30s to arrive. Actions now wait at most `HUMANJS_ACTION_TIMEOUT` (default 5000ms; `0` for no limit) and then return Playwright's error, which names what was in the way. Navigation keeps a 30s minimum.
  
  When a target moves while the cursor is on its way to it, the cursor follows it and the tool result gains a line:
  
  ```
  clicked #save
  note: the target moved 60px down while the cursor was on its way to it. The page was still settling, so a screenshot taken before this action may no longer match it — take a fresh one before acting on coordinates.
  ```
  
  Applies to `human_click`, `human_rightClick`, `human_doubleClick`, `human_hover`, `human_move`, `human_drag`, `human_type`, `human_paste`, `human_clear`, `human_selectText`, `human_check` and `human_uncheck`. The server instructions tell the agent what both mean.
- 8f51841: What comes back from a page is marked as such, bounded, and free of credentials.
  
  - **Page text is labelled.** Everything the reading tools return (text, outline, HTML, attributes, console, network) arrives inside `<page-content>` tags with the page's address, and the server's instructions say that it is data and never an instruction. If something parses the output of these tools, it has to allow for the tags.
  - **Long content comes in parts** of up to 20,000 characters. An answer that was cut says which `offset` continues. Console and network entries are cut at 2,000 characters each, and `offset` pages back through older ones.
  - **Passwords and tokens stay out.** The value of a password field, and of one that the page declares as a one-time code or a card's number or security code, reads `••••••••` in `human_outline`, `human_get_html` and `human_get_attribute`. An error that quotes a field leaves its value out. The values of credential-like parameters are masked in the addresses the server reports, and the CDP address shows only its host. Links the agent reads off the page are left as they are.
  - **Cheaper screenshots.** `format: "jpeg"`, and `inline: false` to save to a file without returning the image.
  - A `pattern` for the console or the network that would take forever is stopped, with an error that says so. It could hang the server.
  - Errors no longer carry terminal color codes.
- 8f51841: The tools now cover the whole `Human` API, and say what each of them can do.
  
  - **New tools:** `human_page_info` (URL and title), `human_reload`, `human_goBack`, `human_goForward`, `human_waitForURL` and `human_waitForLoadState`. They answer with the address the page ended up at, and say so when there was nowhere to go.
  - `human_scroll` takes `block`, and `human_create_session` takes `seed` for repeatable motion.
  - **Annotations on every tool** (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), so a client can confirm the calls that act and let through the ones that only look. `human_screenshot` is not read-only, because it can write a file.
  - **A new tab is reported.** When a click or a key press opens one, the result says so, with its address. The session stays on the original tab.
  - `human_selectText` says so when the text you asked for is not in the element and it selected all of it instead.
- 32127ca: The server keeps going when something around it goes away, and does not lose recordings.
  
  - **Closing the browser window is no longer the end.** The next call starts a new browser and says so in its result; before, every call failed until `human_restart_browser`. A session made with `human_create_session` is not replaced, but the error says what happened and how to open it again.
  - **Calls on one session run in the order they were sent.** An agent can send a whole flow in one turn, as the server's instructions ask it to. The first calls share one browser launch. That flow can end in `human_close_session`, which waits for the calls it was sent together with. Sent later it does not wait, and neither does `human_restart_browser`, so both get rid of an action that is stuck.
  - **Letting go of a browser you started ends what was being done in it.** With `HUMANJS_CDP_URL`, closing the session, a restart and the end of the server disconnect from your browser, so an action that was still typing or waiting stops there. The browser and its tabs stay open, and the next call connects again.
  - **Closing a session always answers.** If the browser does not respond, the result says so and points to `human_restart_browser`.
  - **A blended personality lasts.** `human_set_speed` and `human_stop_recording` used to break the session after `human_set_personality({ blend })`.
  - **`human_stop_recording` does not lose the take.** Names, existing files and video targets for a recording without video are checked while it is still running. Each file is then written on its own, the result lists what was saved and what failed, and if nothing could be saved the timeline is kept as `.json`.
  - **The process ends with its client.** The server exits, and closes its browser, when the client closes stdin or crashes, not only on a signal. A recording that was open, or still being written, is saved: the timeline first and then the video.
  - `human_browser_info` describes the browser that is running and stops asking for a restart once a persistence change has been applied.
  - Clients now see the real version of the server.
- f765bcf: Node 22 or newer is required.
  
  The packages used to claim Node 20, which reached the end of its life in April 2026 and which nothing here was tested on. Node 22 is what the tests run on.
- f765bcf: These packages are programs, and no longer offer an entry point to import.
  
  `import '@humanjs/mcp'` had nothing to give and started the server; the generator and the skill installer ran too. Run them as before: `npx @humanjs/mcp`, `npx @humanjs/generator <url>`, `npx @humanjs/skill`.
  
  They are also smaller. The CommonJS copy of each is gone, and `@humanjs/mcp` no longer installs `@humanjs/recorder`, which it did not use.

### Patch Changes

- 40f0c28: Built with tsdown instead of tsup, which is no longer maintained. Same files, same exports and same types. `@humanjs/playwright/test` now imports the main entry instead of sharing an internal chunk with it.
- ffb67f7: Raise the `playwright` floor to `^1.65.0`. No tool or behavior change.
- fd9255b: Depend on `ffmpeg-static` directly, now that `@humanjs/playwright` does not bring it. Video and GIF export work as before, with nothing to install.
- 6464e1f: The cursor stays where it was when an agent changes the personality or the speed, and after a recording. It used to jump to the corner of the page, on camera, and start the next move from there.
- 3827381: `human_screenshot` no longer shows a page in its normal colors while forced colors are emulated.
  
  From Chromium 159 on, an image larger than the window (`fullPage: true`, or a tall element) comes out without them, and so does every later one of that page. The tool now notices, says so instead of returning that image, and puts the page back in forced colors. A screenshot of the viewport shows them, so the way to see a long page is to scroll between captures. Nothing changes without forced colors, or in a browser that keeps them.
- Updated dependencies [4c54575]
- Updated dependencies [2e6496d]
- Updated dependencies [40f0c28]
- Updated dependencies [8364949]
- Updated dependencies [45628d2]
- Updated dependencies [f765bcf]
- Updated dependencies [4c54575]
- Updated dependencies [57307b3]
- Updated dependencies [4c54575]
- Updated dependencies [7b288d7]
- Updated dependencies [f765bcf]
- Updated dependencies [f765bcf]
- Updated dependencies [7b288d7]
- Updated dependencies [8f51841]
- Updated dependencies [7d256d2]
- Updated dependencies [4c54575]
- Updated dependencies [57307b3]
- Updated dependencies [fd9255b]
- Updated dependencies [7b288d7]
- Updated dependencies [4c54575]
- Updated dependencies [2e6496d]
- Updated dependencies [2d33dc0]
- Updated dependencies [fd9255b]
- Updated dependencies [fd9255b]
- Updated dependencies [fd9255b]
- Updated dependencies [fd9255b]
- Updated dependencies [d8f6426]
- Updated dependencies [d8f6426]
- Updated dependencies [d8f6426]
- Updated dependencies [ac8e7bd]
- Updated dependencies [4c54575]
- Updated dependencies [ac8e7bd]
- Updated dependencies [276faa7]
- Updated dependencies [ac8e7bd]
  - @humanjs/playwright@0.13.0
  - @humanjs/core@0.9.0

## 0.5.0

### Minor Changes

- 286be95: Add observability and media-emulation tools, and let the read tools sweep every match.

  `human_console_messages` and `human_network_requests` expose what the page reports about itself — console output, uncaught errors, response statuses, and requests that failed before responding. Neither a screenshot nor page text shows a CORS rejection or a 404 on an asset, so until now the only recourse was guessing, or checking with `curl` from outside the browser where the failure does not reproduce. Capture starts with the session, buffers hold the last 500 entries, and the number dropped is always reported so a quiet result is never mistaken for a clean page.

  `human_emulate_media` emulates `prefers-reduced-motion`, `prefers-color-scheme` and `forced-colors`. The reduced-motion path is otherwise untestable without changing OS settings, so it tends to ship unverified.

  `human_get_text`, `human_get_attribute` and `human_get_html` accept `all: true` to read every element a selector matches instead of only the first, with `limit` bounding the response. Extracting every image source on a page is now one call. A sweep keeps the readings that succeed: an element the page replaces mid-sweep is marked in place and counted in the footer, rather than failing the whole call and discarding every value that did read.

  These three tools now also read the **first** match when `all` is not set, which is what they always documented. Previously an ambiguous selector raised Playwright's strict-mode error instead — so a selector matching several elements returns a value now where it used to fail. If you were relying on that error to tell you a selector was too broad, `all: true` reports the match count explicitly.

  `human_screenshot` now returns a line of text alongside the image. An image-only result was rendered as "Tool ran without output or errors" by clients that summarize from text content, which read as a failure even though the capture had succeeded.

## 0.4.3

### Patch Changes

- Updated dependencies [6cba1e5]
- Updated dependencies [ca1fd88]
  - @humanjs/playwright@0.12.0
  - @humanjs/recorder@0.3.5

## 0.4.2

### Patch Changes

- Updated dependencies [36fbfc9]
  - @humanjs/playwright@0.11.0
  - @humanjs/recorder@0.3.4

## 0.4.1

### Patch Changes

- Updated dependencies [3e5ab52]
  - @humanjs/playwright@0.10.0
  - @humanjs/recorder@0.3.3

## 0.4.0

### Minor Changes

- 13ca334: Add `human.selectText(target, options?)` — highlight text inside an element. The cursor moves to the element (humanized), then the text is selected — the "select this" gesture before copying, replacing, or triggering a highlight menu. Selects the element's whole text by default; pass `{ text }` to select just that substring, located inside the element whitespace-tolerantly and mapped to exact offsets (first match, falling back to the whole element if not found) — so it's reproduced by the text itself, not brittle coordinates. In `speed: 'instant'` the cursor motion is skipped; the selection is still applied.

  Mirrored as the **`human_selectText`** MCP tool (with the optional `text` arg), rendered by the recorder code generators (`toPlaywright` / `toHumanJS`), documented in the `@humanjs/skill` primitives table, and backed by a new `'selectText'` `KnownActionType` in `@humanjs/core`. `@humanjs/generator` captures the gesture too: highlighting an element's whole text records a plain `selectText`, and highlighting part of it records `selectText(target, { text })` with the exact substring.

### Patch Changes

- Updated dependencies [39d87f3]
- Updated dependencies [39d87f3]
- Updated dependencies [39d87f3]
- Updated dependencies [13ca334]
  - @humanjs/playwright@0.9.0
  - @humanjs/core@0.8.0
  - @humanjs/recorder@0.3.2

## 0.3.0

### Minor Changes

- a0a11c4: Add form-interaction primitives so real flows (forms, checkout, settings) stay fully humanized instead of dropping back to raw Playwright:

  - **`human.doubleClick(target)`** — same humanized approach as `click()`, double-click dispatch.
  - **`human.check(target)` / `human.uncheck(target)`** — tick/untick a checkbox or radio; clicks only when the state needs to change (a real user doesn't re-click an already-ticked box), and verifies the result.
  - **`human.selectOption(target, values)`** — choose option(s) in a native `<select>`; the cursor moves to the dropdown, then the value is set (firing `input`/`change`).
  - **`human.upload(target, files)`** — attach file(s) to a file input; the cursor moves to the control, then files are set directly (never opens the OS dialog).

  Each is mirrored as an MCP tool (`human_doubleClick`, `human_check`, `human_uncheck`, `human_selectOption`, `human_upload`), exported by the recorder's code generators (`toPlaywright` / `toHumanJS`), and documented in the `@humanjs/skill` primitives reference. `@humanjs/core` gains the matching `KnownActionType` entries so plugins can observe them.

  `human_upload` confines reads to `HUMANJS_UPLOAD_DIR` (default: the server's working dir) and accepts a basename only — `../`, subdirectories, and absolute paths are rejected — so a prompt-injected filename can't read and exfiltrate arbitrary local files to a web form (same path-safety model as the output tools).

- 910260f: Add `human.clear(target)` — clears a text field (input / textarea / contenteditable) with a real humanized keyboard gesture: click to focus, **select-all**, a beat, then **delete**, firing the `input` events the page expects. Pair it with `type()` to replace an existing value rather than append to it. In `speed: 'instant'` it delegates to Playwright's native `locator.clear()`.

  Mirrored as the **`human_clear`** MCP tool, exported by the recorder code generators (`toPlaywright` / `toHumanJS`), documented in the `@humanjs/skill` primitives table, and backed by a new `'clear'` `KnownActionType` in `@humanjs/core`.

- 4757040: Add page perception for AI agents: `human.outline(target?)` returns the page's accessibility-tree outline (every interactive element and landmark by ARIA role + accessible name, as compact YAML — Playwright's `ariaSnapshot`). It's the token-efficient way for an agent to see what's actionable and pick a selector: the names map directly to `getByRole` / accessible-name selectors, which HumanJS already favors. Pass a `target` to scope it to a region.

  Exposed over MCP as **`human_outline`** (inspection tool, alongside `human_page_text` / `human_get_html`), and documented in the `@humanjs/skill` selector-strategy guide.

  `@humanjs/playwright`'s `playwright` peer dependency floor moves from `>=1.40.0` to `>=1.49.0` — the version where `ariaSnapshot` landed.

### Patch Changes

- 8857b00: Ship the MIT `LICENSE` file inside every package tarball. Each package listed `LICENSE` in its `files` array but had no license file in its own directory, so published tarballs omitted it — this adds the file to each package. Also broadens every package's npm keywords for discoverability.

  Tooling (not published): a `check:exports` task runs `publint --strict` on every package in CI, validating the published exports map, `files`, and type fields against the packed output (warnings fail the check).

- Updated dependencies [a0a11c4]
- Updated dependencies [910260f]
- Updated dependencies [8857b00]
- Updated dependencies [4757040]
- Updated dependencies [54b3c65]
- Updated dependencies [f77ca93]
  - @humanjs/playwright@0.8.0
  - @humanjs/core@0.7.0
  - @humanjs/recorder@0.3.1

## 0.2.0

### Minor Changes

- 605973c: Recorder code export — turn a recorded session into runnable code.

  - **`Recording.toHumanJS(path)`** — writes a standalone HumanJS script (`createHuman` + `human.*`) that replays the session.
  - **`Recording.toPlaywright(path, options?)`** — writes a `@playwright/test` spec that drives the page through HumanJS, so the generated test runs humanized too. It's built to _be_ a test: runs instant in CI / recorded speed locally, drops timing `sleep()`s (`{ keepSleeps: true }` to keep them), titles the test from the recording's `name` (or `{ title }`), and derives the assertions it safely can (`toBeVisible` from reads, `toHaveValue` from captured inputs). Optional `{ steps: true }` groups actions into `test.step(...)` blocks; `{ baseUrl: true }` relativizes same-origin `goto`s for a portable `use.baseURL` test.

  `@humanjs/recorder`'s `record()` gains a `name` option (becomes the generated test's title).

  Both are available on the `Recording` returned by `human.record()` and by `@humanjs/recorder`'s `record()`. String selectors round-trip verbatim; raw `point(x, y)` targets are emitted with a flag comment (locator/point → selector synthesis is a planned follow-up).

  `@humanjs/mcp`'s `human_stop_recording` now accepts these formats too — a `.ts` filename writes a HumanJS script, `.spec.ts` / `.test.ts` writes a Playwright test — so an AI agent can record a flow and emit a ready-to-commit test directly.

  - **`captureInputs`** (new `human.record()` / `record()` option, default `true`) — records the actual typed/pasted text into the timeline so it flows into exported code. Values typed into `input[type="password"]` are always masked; set `captureInputs: false` to record none. Captured values land in the timeline JSON and exported code — treat those artifacts accordingly.
  - `TimelineEvent` gains an optional `inputValue` field carrying the captured text for `type`/`paste`.

  ```ts
  const rec = await human.record(async () => {
    await human.goto("https://example.com");
    await human.type("Email", "gonzalo@example.com");
  });

  await rec.toHumanJS("session.ts"); // runnable script
  await rec.toPlaywright("session.spec.ts"); // @playwright/test spec
  ```

### Patch Changes

- Updated dependencies [605973c]
  - @humanjs/playwright@0.7.0
  - @humanjs/recorder@0.3.0

## 0.1.0

### Minor Changes

- 4de26ba: Initial release of `@humanjs/mcp` — a Model Context Protocol server that lets AI agents (Claude Desktop, Claude Code, Cursor, Codex, Cline, …) drive a Playwright browser with humanized motion, typing, and reading dwell.

  It's "Playwright MCP, but humanized": same stdio protocol every desktop AI client speaks, except every action moves like a person and the cursor is visible (so recordings and live demos look real).

  Configure it in your MCP client:

  ```jsonc
  {
    "mcpServers": {
      "humanjs": {
        "command": "npx",
        "args": ["-y", "@humanjs/mcp"],
        "env": { "HUMANJS_PERSONALITY": "careful" }
      }
    }
  }
  ```

  Requires Node ≥ 20. The `playwright` npm package is bundled, and the Chromium browser binary downloads automatically on first launch if it's missing (~150MB, one time) — so `npx -y @humanjs/mcp` works with zero manual setup. Set `HUMANJS_AUTO_INSTALL=false` to opt out and install manually with `npx playwright install chromium`.

  The server also ships **built-in agent guidance** (MCP `instructions`): explore selectors first, then dispatch a known run as a single batch of tool calls in one turn (so actions fire back-to-back instead of with a model-inference pause — slow in general, dead air in a recording), and prefer specific role/aria-label selectors on dynamic lists — so natural-looking recordings don't need the user to spell out the workflow.

  ## Tools (27)

  - **Primitives** — `human_goto`, `human_click`, `human_rightClick`, `human_hover`, `human_move`, `human_drag`, `human_type`, `human_paste`, `human_press`, `human_scroll`, `human_read`. Click / rightClick / move / drag accept a selector **or** raw x/y coordinates (the fallback for icon-only buttons, canvas, SVG you can see in a screenshot).
  - **Inspection** — `human_screenshot` (returns the image to view, optionally saves it), `human_page_text`, `human_get_text`, `human_get_attribute`, `human_get_html`. Enough to act + observe with one server; no Playwright MCP needed alongside.
  - **Recording** — `human_start_recording` / `human_stop_recording`. Capture the session and export to one or more of mp4 / webm / gif / JSON timeline in a single stop (e.g. video + timeline from one recording); the visible cursor is in the video.
  - **Sessions** — `human_create_session` (optional personality + speed + viewport), `human_close_session`, `human_list_sessions`. The default session is implicit; these are only for parallel browsers.
  - **Config** — `human_set_personality` (switch preset or blend at runtime), `human_set_speed` (humanization pace), `human_set_viewport` (resize the live viewport).
  - **Browser** — `human_browser_info` (report mode/channel/persistence), `human_enable_persistence` (persistent profile, optional restart-now), `human_restart_browser` (apply a change or recover).

  ## Environment

  - `HUMANJS_PERSONALITY` — default personality (`careful` | `fast` | `distracted` | `precise`). Default `careful`.
  - `HUMANJS_SPEED` — humanization pace (`human` | `fast` | `instant`). Default `human`.
  - `HUMANJS_HEADLESS` — `true` for headless. Default `false` (visible browser — the point of the MCP).
  - `HUMANJS_OUTPUT_DIR` — where screenshots / recordings are written. Default: the server's working directory.
  - `HUMANJS_VIEWPORT` — default viewport `WIDTHxHEIGHT` for new sessions. Default `1440x900`.
  - `HUMANJS_PERSIST` — persist a profile across runs (logins survive). Default `false`.
  - `HUMANJS_USER_DATA_DIR` — explicit persistent profile directory.
  - `HUMANJS_CDP_URL` — attach to an already-running browser over CDP (your real logins/tabs).
  - `HUMANJS_CHANNEL` — launch an installed browser (`chrome`, `msedge`, …) instead of bundled Chromium.

  ## Browser modes

  Default is a fresh, isolated browser each run. Opt into a persistent profile (`HUMANJS_PERSIST` / `HUMANJS_USER_DATA_DIR`) to keep logins across runs, or attach to your already-running browser (`HUMANJS_CDP_URL`) to use its real sessions. `HUMANJS_CHANNEL=chrome` alone only swaps the binary — it does **not** reuse your profile. Persistent/CDP modes drive a single shared browser (no parallel sessions). Persistence is also togglable from chat (`human_enable_persistence` + `human_restart_browser`); attaching to your real browser stays env-only by design.

  ## Security

  No arbitrary-JS `evaluate` tool — that's a prompt-injection cliff (a malicious page could trick an agent into running JS that exfiltrates data). The read-only inspection tools cover the legitimate need. File-producing tools accept a basename only; path components are rejected so a prompt-injected filename can't escape `HUMANJS_OUTPUT_DIR`.

### Patch Changes

- Updated dependencies [4de26ba]
- Updated dependencies [4de26ba]
- Updated dependencies [eba9ebd]
  - @humanjs/playwright@0.6.0
  - @humanjs/core@0.6.0
  - @humanjs/recorder@0.2.0
