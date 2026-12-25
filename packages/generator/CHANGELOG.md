# @humanjs/generator

## 0.4.0

### Minor Changes

- 2bb4e3b: The recording session is yours alone, and it survives a closed window and a failed export.
  
  - **The dashboard opens with the link the CLI prints**, which carries a token made for that run. The connection that delivers your recording is refused without it, and to any page other than the dashboard itself. If you open the dashboard by typing its address, copy the whole link instead.
  - **Closing the recording window no longer ends the session.** The dashboard stays up, and you can edit, run and export what you recorded. The terminal says so. Press Ctrl+C to end the session, which used to happen by itself when the browser closed.
  - **An export that cannot be written says why**, in the dashboard and in the terminal. It used to end the process and take the recording with it.
  - **Editing during a run is safe.** A replay and a video export work on the steps as they were when you started them. The dashboard offers the next one when the last is over, and says when it is busy with a video.
  - A recording holds up to 2,000 steps, and 10 million characters in all. The terminal and the dashboard say when it is full.
- 22d9acb: The recorder writes down what you did, so that replaying it ends in the same place.
  
  **Typing**
  - One step per field, with what the field ended up holding. Pausing halfway used to add a second step that typed everything again. The click that enters the field is part of that step, which clicks it on replay: two clicks closed the lists that open on the first.
  - A field that already had text gets a `clear` first. A paste is a `paste`, not a shortcut plus the text.
  - Enter in a textarea or an editor is a line of the text, unless the page uses it to send. That holds for editors that make their own lines, as the ones built on ProseMirror, Quill or Lexical do.
  - Text with a tab, or with a line that was not started with Enter alone, is a `paste`, so that replaying it does not leave the field or send the message.
  - A field the page empties as you go, such as one for tags, gets a step each time.
  - The keys that choose a word in an input method belong to the text.
  
  **Clicks**
  - A click goes to the element you clicked, unless it is part of a button, a link or another control. It used to go to any ancestor with a `role`, a whole dialog included.
  - Clicks the browser makes by itself are no longer extra steps: Enter in a form, a label clicking its field, a checkbox. A styled checkbox is checked through its label.
  - Clicking a button several times quickly records every click, and a click that leaves the page at once is kept. Two on the same thing are a `doubleClick`.
  - Lists and menus that react to the press are recorded: the button that opens one, and the option that goes away as it is chosen. So are the keys that move in them, and Shift+Tab.
  - A click with a hand that moves a little is a click, not a drag.
  
  **Selectors**
  - Accessible names are computed the way Playwright computes them, so `role=link[name="Title Desc"]` finds the card it was recorded on.
  - The first selector offered finds that element and no other. The second "Delete" of a list no longer gets the selector of the first.
  
  **More of the page**
  - Fields, buttons and panels inside web components, tabs the page opens on its own site, sliders, and the value of date, time, month, week and color fields.
  - Scrolling a panel is recorded inside that panel. It used to scroll the page. Pages that smooth the wheel are recorded where they end up.
  - A drag that starts and ends on one element records where the pointer went, and drags have a selector picker for each end.
  - Choosing a file adds an `upload` step for you to complete with its path.
  
  Steps that cannot be replayed yet say so, in the dashboard and as a comment in the export: the ones in an iframe or another tab, clicks with a key held, and uploads without a path. A run leaves them out.
- ac8e7bd: The dashboard's **Run** shows a step it had nothing to replay for, such as a masked password, as skipped, with the reason on hover, instead of a green check mark.
  
  A step marked as a secret takes its text from the environment variable when you press **Run**, as the exported test does, and fails naming the variable when it is not set.
  
  Exported specs add a `toHaveValue` only where it is known to hold: for text that went into an empty field, with what the field held afterwards. It used to follow every typed text, also into a field that already had a value or that the page reformats. Add the assertions you want with **+ assert**.
- f765bcf: Node 22 or newer is required.
  
  The packages used to claim Node 20, which reached the end of its life in April 2026 and which nothing here was tested on. Node 22 is what the tests run on.
- f765bcf: These packages are programs, and no longer offer an entry point to import.
  
  `import '@humanjs/mcp'` had nothing to give and started the server; the generator and the skill installer ran too. Run them as before: `npx @humanjs/mcp`, `npx @humanjs/generator <url>`, `npx @humanjs/skill`.
  
  They are also smaller. The CommonJS copy of each is gone, and `@humanjs/mcp` no longer installs `@humanjs/recorder`, which it did not use.

### Patch Changes

- 40f0c28: Built with tsdown instead of tsup, which is no longer maintained. Same files, same exports and same types. `@humanjs/playwright/test` now imports the main entry instead of sharing an internal chunk with it.
- ffb67f7: Raise the `playwright` floor to `^1.65.0` and the `ws` floor to `^8.22.2`, and rebuild the dashboard against `framer-motion` 14.
  
  No behavior change. The dashboard is the one place a `framer-motion` major reaches published code, so drag-to-reorder was re-run end to end in a real browser against the rebuilt bundle: same resulting order, same messages on the wire.
- 57307b3: Recorded text stays text in exported code.
  
  `toPlaywright()`, `toHumanJS()` and the generator's exports now treat every recorded string as data, including the type of an action they do not recognise, which used to go into a comment as it was. The generator also accepts only the actions its own recorder sends, rebuilt from their known fields.
  
  A step marked secret is now rendered by the code generator itself, as `fromEnv('APP_PASSWORD')` with a small helper that fails by name when the variable is not set. It no longer gets a derived `toHaveValue`, which would print the secret when it failed.
  
  Step labels typed into the generator's dashboard appear in the exported code, as a comment above the step and as the title of the `test.step` they open. They were documented, and dropped.
- fd9255b: Depend on `ffmpeg-static` directly, now that `@humanjs/playwright` does not bring it. Video and GIF export work as before, with nothing to install.
- 57307b3: Passwords stay out of recordings in the cases that slipped through.
  
  `human.record()` decided whether a field was a password before the action ran, and recorded the value anyway when it could not tell within a second. A password field that took longer to appear had its value written to the timeline and to exported code. The decision is now made with the field found and focused, right before the text goes in. It also recognises a field reached through its label, and one a "show password" toggle has turned into plain text when the page declares `autocomplete="current-password"` or `"new-password"`. When the field cannot be inspected, the value is left out.
  
  The text is also followed to the end. `human.type('#user', 'ada\tsecret')` goes on into the next field, and a page can move the focus by itself, on Enter or once a field is full. If any of the fields it went into holds a password, none of the text is recorded.
  
  Fields declared as a one-time code or a card number (`autocomplete="one-time-code"`, `"cc-number"`, `"cc-csc"`) are masked as well. An exported flow that fills one now has a blank to complete, as it has for a password.
  
  In the generator, a field that was ever a password stays masked after such a toggle, and so does the field a page puts in its place to show it. The same fields are masked by `autocomplete`, and tabbing through a masked value in the dashboard no longer turns it into an empty one.
  
  If you have committed a timeline or a spec recorded against a login form, check it for the password, and for the text of a step that typed a user name and a password in one go.
- Updated dependencies [4c54575]
- Updated dependencies [2e6496d]
- Updated dependencies [40f0c28]
- Updated dependencies [8364949]
- Updated dependencies [45628d2]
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

## 0.3.1

### Patch Changes

- Updated dependencies [6cba1e5]
- Updated dependencies [ca1fd88]
  - @humanjs/playwright@0.12.0

## 0.3.0

### Minor Changes

- 36fbfc9: Add `recordReplay(page, timeline, options?)` — replay a recorded `Timeline` against a live page **while capturing frames**, and get back a `Recording` you export with `.toVideo()` / `.toGif()`. It's the timeline twin of `human.record()` (which captures a live callback): same humanized motion, cursor overlay on by default (the video's whole point is to show the cursor move), no `@playwright/test` needed. It returns the `Recording` even if the replay fails partway — the video just stops there. Composes `replayTimeline` + the recorder's frame poller + ffmpeg assembly; no new dependencies.

  `@humanjs/generator` uses it for **Export .mp4 / .gif** buttons in the dashboard: they replay the curated recording in a fresh, capture-free window and write a clean `.mp4` / `.gif` of exactly the flow — no fumbles or thinking pauses — to the working directory. Great for the demo / tutorial-creator audience and side-by-side hero clips. Shares the Run busy-guard (one replay/export at a time) and surfaces failures in the dashboard.

### Patch Changes

- Updated dependencies [36fbfc9]
  - @humanjs/playwright@0.11.0

## 0.2.0

### Minor Changes

- 3e5ab52: Add `replayTimeline(page, timeline, options?)` — replay a recorded `Timeline` against a live page, driving it through the same humanized primitives the exported test uses. Runs each event in order, reports per-step pass/fail via an `onStep` callback, and **stops at the first failure** (like a real test). `assert` events are evaluated with plain Playwright APIs (no `@playwright/test` dependency). Supports an `AbortSignal` to cancel an in-flight run, and resolves with a `ReplayResult` (`status`, per-step results, `failedIndex`, `durationMs`). Defaults to `speed: 'human'` with the cursor on, so the replay is watchable.

  `@humanjs/generator` uses it to power a new **Run** button in the dashboard: replay the curated recording in a fresh, capture-free window and see each step go green or red live, with an overall pass/fail banner — closing the record → edit → verify loop. The run is cancellable and never re-records itself.

### Patch Changes

- Updated dependencies [3e5ab52]
  - @humanjs/playwright@0.10.0

## 0.1.0

### Minor Changes

- 39d87f3: Initial release of `@humanjs/generator` — a visual recorder that turns a real browsing session into a clean, humanized Playwright test.

  `npx @humanjs/generator <url>` opens a real Chromium window and a local (loopback-only) dashboard. As you click, type, scroll, drag, select text, and navigate, each action streams into the dashboard as a step captured with a role-first selector (ARIA role + accessible name → label → text → test id → `#id` → CSS → XPath). The dashboard is a full editor:

  - **drag to reorder**, delete, relabel (label → comment), and edit captured values
  - a per-step **selector picker** over the ranked candidates
  - **point-and-add assertions** (`toBeVisible` / `toHaveText` / `toHaveURL`)
  - a **secret toggle** that exports a value as `process.env.X` instead of a literal (passwords are always masked)
  - a **personality switcher** (`careful` / `fast` / `distracted` / `precise`)
  - a live, syntax-highlighted code preview that updates on every edit

  Export a `@humanjs/playwright/test` spec (`.spec.ts` / `.test.ts`) or a standalone HumanJS script (`.ts`). The curated timeline runs through `@humanjs/playwright`'s codegen, so generated specs stay in lockstep with the library. Requires Node ≥ 20 and the Playwright Chromium browser (`npx playwright install chromium`).

### Patch Changes

- 13ca334: Add `human.selectText(target, options?)` — highlight text inside an element. The cursor moves to the element (humanized), then the text is selected — the "select this" gesture before copying, replacing, or triggering a highlight menu. Selects the element's whole text by default; pass `{ text }` to select just that substring, located inside the element whitespace-tolerantly and mapped to exact offsets (first match, falling back to the whole element if not found) — so it's reproduced by the text itself, not brittle coordinates. In `speed: 'instant'` the cursor motion is skipped; the selection is still applied.

  Mirrored as the **`human_selectText`** MCP tool (with the optional `text` arg), rendered by the recorder code generators (`toPlaywright` / `toHumanJS`), documented in the `@humanjs/skill` primitives table, and backed by a new `'selectText'` `KnownActionType` in `@humanjs/core`. `@humanjs/generator` captures the gesture too: highlighting an element's whole text records a plain `selectText`, and highlighting part of it records `selectText(target, { text })` with the exact substring.

- Updated dependencies [39d87f3]
- Updated dependencies [39d87f3]
- Updated dependencies [39d87f3]
- Updated dependencies [13ca334]
  - @humanjs/playwright@0.9.0
  - @humanjs/core@0.8.0
