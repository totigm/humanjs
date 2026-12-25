# @humanjs/playwright

## 0.13.0

### Minor Changes

- 4c54575: Actions take the time the personality plans for them.
  
  Every mouse move, key and wheel turn is a round trip to the browser, and that time was added on top of the pauses in between. Steps now run against the clock, making up at most 50ms: after a page froze, the rest of a text is not typed in one burst. With `careful`, a 1000px mouse move planned at 594ms took 830ms and now takes 610ms; a 900px scroll planned at 2.3s took 2.9s and now takes 2.3s.
  
  **Motion is a little faster than it was**, most visibly when scrolling. To keep the pace of an earlier version, raise the personality's `speed`: `{ extends: 'careful', speed: 1.3 }`. A browser handles one mouse move per frame, so the quickest moves of the `fast` preset still take around 430ms, longer than planned.
- 45628d2: Humanized actions now keep Playwright's guarantees: they land on the element that was asked for, and fail when a plain Playwright action would.
  
  A humanized click measures its target, walks the cursor there for most of a second, and then pressed **at the coordinates it had measured before the walk**. Whatever the page did in between was ignored, and the action reported success:
  
  | Page | `speed: 'human'` (before) | `speed: 'instant'` |
  |---|---|---|
  | Target covered by an overlay | resolved; the overlay got the click | throws |
  | Target is `disabled` | resolved; nothing was clicked | throws |
  | Layout shifts 60px during the approach | resolved; asked for **Save**, clicked **Delete account** | clicks Save |
  
  So the same test could pass humanized and fail in CI, and an agent could be told `clicked #buy` about a click that went to a cookie banner.
  
  The press now goes through the locator — `locator.click()` at the exact spot the cursor is resting on — so it carries Playwright's actionability checks at the moment it happens. Both speeds give the same answer on all three pages above. The same applies to `rightClick`, `doubleClick`, the focusing click inside `type` / `paste` / `clear`, `check` / `uncheck`, `hover`, and the grab of a `drag`. An element that is attached but not visible yet is now waited for, as Playwright does, instead of failing immediately.
  
  **This can turn a passing humanized run into a failing one.** Where it does, the click was not reaching its target before either; the error now says what was in the way.
  
  Before pressing, the cursor looks again and walks to a target that moved, also when the page is still busy with whatever moved it. Each correction is reported:
  
  - `ActionResult.targetShifts` — `{ dx, dy }` in CSS pixels, one entry per re-aim — on the result every plugin's `afterAction` receives, and on the matching event of a recorded timeline. New `TargetShift` type exported from `@humanjs/core`.
  - `targetShiftReporter(report)` — a ready-made plugin that turns those into one line each (`click #save: target moved 60px down while the cursor was on its way to it`) — and `describeTargetShifts(shifts)`, the formatter behind it.
  - The `@humanjs/playwright/test` fixture attaches each one to the test as a `target shifted` annotation, visible in the HTML report.
  
  A reported shift is a place where a real user, who cannot re-aim mid-reach, would have clicked whatever slid under their cursor. A target that moved and is still under the cursor, like a button that lifts on `:hover`, is not one, and neither is a scroll the library did itself.
  
  The spot is picked on the element, not only inside its box. A link that wraps onto a second line, or anything rotated or round, has a box with parts that belong to something else, and those are avoided.
  
  `drag` reaches further, and always lets go:
  
  - A drop target that is off screen is scrolled to: before the grab if both ends fit on the screen together, otherwise with the button held.
  - A drop target that changes when the drag starts ("Drag files here" becoming "Release to drop") is still the one that was asked for, and gets the drop.
  - If the drop cannot be reached, the action fails with the button released and the source not clicked. The button used to stay down for whatever came next.
  
  After an action that had to scroll, the next one starts from where the cursor really is, also in `speed: 'instant'`.
  
  Not changed: raw `Point` targets are clicked as given (there is no element to check against), and the drop of a `drag` is not checked (mid-drag, the element under the cursor is the one being dragged). `speed: 'instant'` hover and the instant-mode grab of a drag now go through `locator.hover()` as well, so they agree with their humanized counterparts. Seeded runs on a page that holds still are unchanged, and on one that moves only the correction differs: it is drawn from a stream of its own.
- 4c54575: `human.cursorPosition` says where the session left the cursor.
  
  Speed and personality are fixed when a session is created, so changing them means creating another `Human` on the same page. Pass the old one's position on, and the cursor carries on from where it is instead of jumping to the corner first:
  
  ```ts
  const quick = await createHuman(page, {
    personality: 'fast',
    initialMousePosition: slow.cursorPosition,
  });
  ```
- 4c54575: Keys reach the page the way a keyboard sends them, at every speed.
  
  - `human.press('a')` types `a`. It typed `A`.
  - In a chord, a letter is lower-case unless `Shift` is part of it: the page sees `event.key === 's'` for `Mod+S`, so shortcut handlers that compare with `'s'` fire. `press('Mod+S')` is still how to write it.
  - The plus key works: `press('+')`, `press('Mod++')`.
  - A `human.press` right after another key waits for as long as the personality takes between two keys. Two of them arrived in the same instant, and a page that handles the first a moment later, like a select that moves its highlight, had the second act on what was there before. Not in `speed: 'instant'`. The gaps have a stream of their own, so seeded runs keep their draws.
  - `human.type` types an emoji as one character. It was sent in halves.
  - A line break is one press of Enter however it is written, and a tab is the Tab key, in `speed: 'instant'` too. Instant mode pressed Enter twice for `\r\n`, and put a tab character in the field where the other speeds moved to the next one.
  - `human.type` and `human.paste` put the text after what the field already holds. In the humanized speeds it landed wherever the click fell, which in a field full of text was in the middle of it and depended on the seed; in instant mode it landed at the start. A page that selects a field's content when it is entered, or an input mask that places the caret, still has its way.
  - `human.type` and `human.paste` can set `date`, `time`, `month`, `week`, `datetime-local` and `color` inputs, with the value written as HTML writes it (`'2026-02-02'`). Keys typed into a date go to its day, month and year one at a time, and came out as another date. A value the field cannot take is an error, and leaves the field as it was.
  - `human.type`, `human.paste` and `human.clear` click the field at every speed. Instant mode did not, and could report text it had typed nowhere: into a field that was covered or disabled, or through an element that hands the focus on to the field. The first two now fail like the click does, and the last one works. A read-only field is an error at every speed.
  - The target of those three can be the `<label>` of a field, or part of a rich-text editor. The text goes after what the field, or that part, already holds, and `clear` empties no more than that part.
  - `human.clear` empties a date, time or color input at every speed. The humanized ones cleared one part of a date and left the rest.
  - An error from any of them does not contain the text that was being typed, in what is thrown, in what plugins receive or in a recorded timeline.
  
  `planTypeKeystrokes` in `@humanjs/core` plans one keystroke per character a reader sees. Plans for text without emoji or combining characters are the same as before.
  
  **On upgrade:** in `speed: 'instant'`, typing into a filled field used to put the text in front, and typing over a selection made with `selectText` replaced it. Both now add to the end, as in the other speeds. `clear` the field first to replace what it holds. The page also gets a click before the keys, and a field that cannot be clicked or is read-only fails the action instead of staying as it was.
- 7b288d7: `mouse.overshootProbability` does what it says.
  
  The setting has been in every personality and nothing read it. With that probability the cursor now passes its target by a few pixels, stops, and comes back, on `click` and everything that clicks, `hover`, `move`, the approach of `selectOption` / `upload` / `selectText`, and the grab of a `drag`. Not on the drop, not on short moves, and never on a touch pointer. The action lands on the same point either way.
  
  The presets already had values for it: 0.05 for `careful`, 0.03 for `fast`, 0.15 for `distracted`, 0.005 for `precise`. Set it to 0 for a cursor that always goes straight there.
  
  **Seeded runs:** overshoots are drawn from a stream of their own. A seeded run without one is identical to the same run before, and in a run with one everything else stays the same: the clicks land on the same points, and the typing has the same rhythm.
- f765bcf: Node 22 or newer is required.
  
  The packages used to claim Node 20, which reached the end of its life in April 2026 and which nothing here was tested on. Node 22 is what the tests run on.
- fd9255b: `@humanjs/playwright` no longer installs ffmpeg.
  
  Only video and GIF export need it, and it came with every install: a 45–80 MB binary under the GPL, for people who wanted `click` and `type`. It is now looked up when an export starts, in this order:
  
  1. `FFMPEG_PATH`, the path of an ffmpeg binary;
  2. `ffmpeg-static`, if it is installed next to this package;
  3. `ffmpeg` on the `PATH`.
  
  **What you have to do**
  
  - You call `toVideo()` or `toGif()` on a recording made with `human.record()` or `recordReplay()`, from `@humanjs/playwright` directly: install it yourself, with `npm install ffmpeg-static`, or have an ffmpeg by one of the other two routes. With pnpm, also run `pnpm approve-builds` once, because pnpm does not run the script that downloads the binary until you allow it.
  - You use `@humanjs/recorder`, `@humanjs/cli`, `@humanjs/mcp` or `@humanjs/generator`: nothing. They depend on `ffmpeg-static` themselves.
  - You do not export video or GIFs: nothing, and your next install is smaller.
  
  When there is none, the export fails and says which of the three to do. `FFMPEG_PATH` was already in the old error message, but nothing read it; now it works. The new `resolveFfmpeg()` returns the binary an export would use or throws that same error, for finding out before a long recording instead of after it.
- 7b288d7: Plugins observe: a hook that throws never changes what an action does or reports.
  
  An error in `beforeAction`, `afterAction` or `onError` used to reach the action. A click that had landed was reported as failed and written to the timeline twice, the plugins after the broken one were not called, and an error in `onError` replaced the one that mattered. Now the action goes on and returns or throws what it would have, it is recorded once, and every other hook still runs. The first error from each hook is reported as a console warning that names the plugin and the hook. An error in `install` still fails `createHuman`.
  
  `afterAction` gets what the action found out: `result.value` is the `ScrollResult`, `ReadResult` or `ClickResult` of a `scroll`, `read` or click. It is absent for every other action, and never contains text that was typed, pasted or read.
  
  The docs now say what hooks receive. They promised a `words` param on reads and a scroll result that never arrived, and said that `sleep` fires no events, which it does.
  
  **On upgrade:** a `beforeAction` that throws no longer prevents the action. To stop a run on what a plugin sees, keep it in the plugin and check it from the script.
- 4c54575: `human.read` fails when there is nothing to read, and takes the time it planned.
  
  - A target that is missing, or that matches several elements, throws Playwright's own error. It used to count as zero words and return at once.
  - The text of an SVG is read too.
  - The cursor sweeps only the lines that are on screen, not ones below the fold or scrolled out of their container. In an iframe, too, it goes over the text; it went to the same spot counted from the corner of the page.
  - Its moves are limited to what fits in the read: one per frame. A table of 75 cells, planned as a 33 second read, took 75 seconds, because every cell got 60 moves. It takes 33 now. Where there is no time for a proper sweep of every line, some are skipped.
  
  Seeded scans are unchanged for text that is on screen and has time for all its moves, which is most prose at the default speed. Where either limit applies the scan is another one, and everything after it in the run stays the same.
- 2d33dc0: `recording.toHumanJS(path, { flow: true })` writes the session as a flow for the `humanjs` command: a file that exports the actions and leaves the browser to `npx @humanjs/cli run`. It needs nothing installed next to it, and every flag of the command applies. Without the option it is still the standalone script that opens its own browser. `generateHumanJS(timeline, { flow: true })` returns the same as text.
- fd9255b: `recording.save(path)` writes a recording in the format its filename asks for.
  
  ```ts
  await recording.save('checkout.mp4');     // video (.webm too)
  await recording.save('checkout.gif');
  await recording.save('checkout.json');    // timeline
  await recording.save('checkout.spec.ts'); // Playwright test (.test.ts too)
  await recording.save('checkout.ts');      // HumanJS script
  ```
  
  `record({ output })` in `@humanjs/recorder` uses it, so `output` now takes all of those and not only video and GIF. For the ones that are written from the action log it captures no frames. An extension that is not supported, or a missing ffmpeg, is reported before a browser is opened; it used to surface after the session, and take the recording with it.
  
  `@humanjs/playwright` also exports `resolveRecordingFormat(path)` and `recordingNeedsFrames(format)`, the rule behind it.
- fd9255b: A recording knows the page it started on.
  
  `record({ url })` opened the page before the recording began, so the timeline, the exported test and the exported script all left that step out and started on an empty page. It is now their first step. The video is as before: it starts with the page loaded.
  
  `human.record()` takes the same option:
  
  ```ts
  const rec = await human.record({ url: 'https://example.com' }, async () => {
    await human.click('#start');
  });
  ```
- ac8e7bd: `replayTimeline` reports what it did not do, and runs the way the recording did.
  
  - **`skipped` is a new step status**, with a `reason`, and the result counts them in `skipped`. A masked password, a read recorded only as a word count, a step that failed while recording and an action type this version does not know were all reported as `pass` without anything having happened. If you `switch` over a step's status, add the case.
  - **Settings come from the timeline.** `personality`, `speed` and `seed` are the recorded ones unless you pass others. They used to be `careful`, `human` and no seed, whatever the recording said, so a timeline recorded at `speed: 'instant'` now replays instantly: pass `speed: 'human'` to watch it. The clip `recordReplay` returns is stamped with the settings it really used.
  - **Secrets replay.** A `type` or `paste` step with `params.secret` reads its text from that environment variable, as exported code does, and fails naming it when it is not set. The replay reads only the variables you list in `secrets: ['APP_PASSWORD']`, and does not start when the timeline asks for another. `timelineSecrets(timeline)` says which ones it asks for.
  - **`parseTimeline(json)` is new.** It checks a timeline that comes from a file and says which event is wrong and why. It rejects unknown action types, missing or mistyped params, and files written by a newer version of the format.
  - **A page that is closed during a pause fails the replay.** With a pause at the end, a browser that had quit in the middle of it was reported as `pass`. So was a check of the URL after the page was gone.
  - The events are copied when the run starts, so changing your list meanwhile does not change the run.
- 4c54575: `human.scroll` ends where it says it does, and fails when it cannot.
  
  - **It lands on the target.** An overshoot no longer goes past the edge of the page or container, where the browser absorbed the way out and still obeyed the way back: `scroll('end')` could stop a quarter of the distance short. Fractions of a pixel are carried from one wheel event to the next instead of being lost on each. After the motion the position is read back and whatever is missing is made up, so `'human'` and `'instant'` end in the same place, also on pages with `scroll-behavior: smooth` or scroll snapping.
  - **`ScrollResult.to` is measured**, not the position that was planned.
  - **A page scroll moves the page**, also when the cursor is resting on a list, panel or iframe that scrolls on its own.
  - **`within` finds the element through its locator.** Selectors with quotes, `getByRole` / `getByText` locators and `text=` selectors work; before, they scrolled to the wrong element or not at all. A selector still means what it means on the page, and only what the container holds counts, so it no longer has to be unique on the page. A `Locator` that resolves to something outside the container is an error.
  - **It scrolls what the page scrolls.** Where that is `<body>` inside a fixed `<html>`, the body moves. A page that is locked with `overflow: hidden`, as behind an open dialog, stays where it is at every speed; the humanized ones still turn the wheel. Content that starts at the far edge can be scrolled: a chat thread laid out with `column-reverse`, a row that runs from right to left.
  - **`{ by }` and `{ to }` refuse what is not a number**, and the error names the option. `NaN` used to scroll to the top.
  - **A missing or ambiguous target throws** Playwright's own error (a timeout, or a strict mode violation), like in every other primitive. It used to report success without moving. An element that is on the page but not rendered still leaves the scroll where it is.
  - If images load above an element while the page is on its way to it, the scroll follows the element. A feed that grows as it is scrolled is not chased.
  - The cursor walks to a container instead of appearing there, and the next action starts from it. The walk is drawn from a stream of its own, so the rest of a seeded run keeps its draws.
  
  `planScroll` in `@humanjs/core` takes optional `bounds`, which limit the overshoot. The plan makes the same number of random draws with and without them.
  
  **On upgrade:** a `human.scroll('#typo')` that went unnoticed now fails after the page's timeout. In `speed: 'instant'` a locked page used to be moved, and is not any more. Seeded wheel deltas differ by less than a pixel each.
- ac8e7bd: A recording holds everything a replay needs, and exports only claim what was seen.
  
  Recorded now, and honoured by `replayTimeline`, `toPlaywright()` and `toHumanJS()`:
  
  - **Scroll and read options.** `scroll('end', { within: '#chat' })` used to come back as a scroll of the page, and `{ axis: 'x' }` as a vertical one.
  - **`Locator` targets**, as the selector behind them. `human.click(page.getByRole('button', { name: 'Save' }))` was written down in its printed form, which is not a selector: the replay failed and the exported test could not run. The one kind still without a selector, a Locator made from an iframe's `Frame` object, is marked as such.
  - **The seed as you gave it.** `seed: 42` was exported as `'42'`, which is a different session.
  - **The whole personality** when it is a blend, an extension or your own, in a new `personalityProfile` field. Only its name was kept, and exported code named a preset that does not exist.
  - **The size of the page**, in a new `viewport` field. Exported code opens the page at that size. A replay runs on the page you give it: open that one with `viewport: timeline.viewport`.
  - **Options given as elements.** `selectOption('#size', await page.$('option'))` is recorded as the value of the option. It used to leave a timeline that could not be read back.
  - **That a file came from memory.** An upload of `{ name, mimeType, buffer }` keeps the name and says that there is no path. Replaying it asks for one, where it used to attach whatever file had that name.
  
  Exported tests assert less, and what they assert holds. `toHaveValue` now comes from what an empty field held after the text went in, so a phone number the page reformats is right and a `contenteditable` gets no assertion. A step that failed while recording and was caught by your script, such as a cookie banner that was not there, is left out as a comment instead of exported as a step. Keys outside the typed vocabulary compile under `tsc --strict`.
  
  The JSON format is still version 1. Timelines recorded before this keep replaying, without the parts they never had. `params.target` for a `Locator` is now the selector, also for plugins, and `Timeline.seed` can be a number.
- 276faa7: Point with a finger on touch contexts.
  
  On a browser context created with `hasTouch: true` (a Playwright device descriptor, a mobile project), `createHuman` now drives the page with touch instead of a mouse, and the same script runs unchanged:
  
  - `click`, `check`, the focusing press of `type` — a tap through `locator.tap()`, with the same actionability checks and `targetShifts` reporting as a click. The reach keeps its timing but dispatches nothing; there is no misclick.
  - `doubleClick` — two taps the page receives as one `dblclick`.
  - `hover` / `move` — bring the target into view and take the time a hand takes to reach it, `hover` with a dwell at the end; nothing is dispatched, because a touch screen has no hover.
  - `scroll` — a swipe that comes to rest before lifting and is measured after every stroke and corrected until it lands within 2px.
  - `drag` — press, hold, slide, lift. Both ends have to fit on the screen together, because a finger that holds something cannot scroll; if they do not, it fails before touching anything. A drag that fails later is cancelled (`touchcancel`), so it does not tap its source.
  - The cursor overlay becomes a contact point with a tap ripple, visible in recordings.
  
  New option `pointer: 'auto' | 'mouse' | 'touch'` (default `'auto'`), and `human.pointer` reports which one the session uses. `'auto'` asks Playwright whether the context accepts taps, so a touchscreen laptop on a desktop context keeps the mouse. `pointer` never emulates a device; the context does.
  
  Swipes and touch drags use the Chrome DevTools Protocol and are Chromium-only; elsewhere scroll uses plain humanized scrolling and drag uses the mouse. `rightClick` stays a right-button click: in emulated mobile Chromium a long press fires no `contextmenu`.
  
  `@humanjs/core` exports the `Pointer` type and `PluginContext.pointer`, so plugins can tell which input a session uses.
- ac8e7bd: A personality name that does not exist is an error, with the valid names in it.
  
  `resolvePersonality('carefull')` returned `undefined`, and so did `{ extends: 'carefull' }`. TypeScript catches the typo in a literal, but not a name that arrives through a cast, a config file or plain JavaScript, and the session then failed on its first humanized action with a message about something else. It now throws where the name is resolved, which includes `createHuman()` and `blend()`.
  
  `isPresetName(name)` is new, to check a name before using it.

### Patch Changes

- 2e6496d: `goBack()`, `goForward()`, `waitForURL()` and `waitForLoadState()` work in a browser that keeps pages in memory.
  
  Chrome shows a page you go back to as it was, without loading it again. Playwright starts its own browsers with this switched off, but not one you attach to: there, going back showed the page and then failed at the timeout, waiting for a load that never came.
- 40f0c28: Built with tsdown instead of tsup, which is no longer maintained. Same files, same exports and same types. `@humanjs/playwright/test` now imports the main entry instead of sharing an internal chunk with it.
- 8364949: Report dropped frames once, in one line, instead of a stack trace each.
  
  A recording survives a failed screenshot — it drops that frame and carries on — but it used to announce each one with the full Playwright error: about twenty lines of call log and stack for something nobody can act on. A page that missed a frame now and then buried the output of a run that had, in fact, succeeded.
  
  The capture now counts what it loses and says so once, when it finishes:
  
  ```
  humanjs capture: dropped 2 of 412 frames (page.screenshot: Protocol error (Page.captureScreenshot): Unable to capture screenshot). The recording is otherwise complete; set HUMANJS_DEBUG=1 to see each failure.
  ```
  
  A run that lost nothing prints nothing. `HUMANJS_DEBUG=1` brings back the full error for every lost frame, for chasing a page that drops more than it should. Frames lost to a failed write are counted the same way.
  
  What is still reported immediately, and still loudly: ten consecutive failures stop the capture and say the recording ends early, and exporting a recording with no frames at all still throws.
- 57307b3: Recorded text stays text in exported code.
  
  `toPlaywright()`, `toHumanJS()` and the generator's exports now treat every recorded string as data, including the type of an action they do not recognise, which used to go into a comment as it was. The generator also accepts only the actions its own recorder sends, rebuilt from their known fields.
  
  A step marked secret is now rendered by the code generator itself, as `fromEnv('APP_PASSWORD')` with a small helper that fails by name when the variable is not set. It no longer gets a derived `toHaveValue`, which would print the secret when it failed.
  
  Step labels typed into the generator's dashboard appear in the exported code, as a comment above the step and as the title of the `test.step` they open. They were documented, and dropped.
- f765bcf: `@humanjs/playwright` and `@humanjs/recorder` accept any compatible patch of the `@humanjs` package they depend on, where they used to ask for one exact version. Upgrading one of them no longer leaves two copies of the other in your project.
  
  `@humanjs/recorder` now states the Playwright version it needs: 1.49 or newer. It said 1.40, but `@humanjs/playwright`, which it is built on, has required 1.49 for some time.
- 7b288d7: The cursor overlay shows one cursor.
  
  - A page has one, however many times it is installed. Installing it on a context and then creating a session on one of its pages drew two cursors and two click ripples after each navigation. The first install stays, with its options.
  - An iframe shows none until the pointer enters it, and the page's own hides while it is in there. That holds for one that opens under a pointer at rest, as a payment dialog does. Every ad and payment form used to have an arrow parked in its corner, in recordings too.
- 8f51841: `human.outline()` no longer includes passwords, one-time codes or card numbers.
  
  The outline gives the current value of every text field, and that included these. They now read `••••••••`, also where an element takes its name from what is inside it (a table row, a button). It goes by the field's type, and by its `autocomplete`: `current-password`, `new-password` (which covers a "show password" toggle that turns the field into plain text), `one-time-code`, `cc-number` and `cc-csc`. Fields inside open shadow roots are covered.
- 7d256d2: The cursor overlay works on pages with a strict content security policy.
  
  On a page that requires Trusted Types there was no cursor, and an error in the page. On one that forbids inline styles the click ripple did not play and was off to the side of the click, and the console got three errors for each page load. The overlay is now drawn without markup strings, `style` attributes or `<style>` elements, so there is nothing for a policy to refuse.
- 4c54575: A target inside a list, a sidebar, a board or an embedded document is scrolled to in there.
  
  A click on a row further down a scrollable list scrolled the whole page to where the row would have been, and back, with the list jumping to the row at the last moment. Now the list scrolls, with the same motion as `human.scroll({ within })`, and the page only moves if the list itself is off screen. A target off to the side is scrolled to sideways.
  
  A `drag` can go from one end of such a list to the other: the list is scrolled with the button held. With a finger both ends have to show at once.
- 57307b3: Passwords stay out of recordings in the cases that slipped through.
  
  `human.record()` decided whether a field was a password before the action ran, and recorded the value anyway when it could not tell within a second. A password field that took longer to appear had its value written to the timeline and to exported code. The decision is now made with the field found and focused, right before the text goes in. It also recognises a field reached through its label, and one a "show password" toggle has turned into plain text when the page declares `autocomplete="current-password"` or `"new-password"`. When the field cannot be inspected, the value is left out.
  
  The text is also followed to the end. `human.type('#user', 'ada\tsecret')` goes on into the next field, and a page can move the focus by itself, on Enter or once a field is full. If any of the fields it went into holds a password, none of the text is recorded.
  
  Fields declared as a one-time code or a card number (`autocomplete="one-time-code"`, `"cc-number"`, `"cc-csc"`) are masked as well. An exported flow that fills one now has a blank to complete, as it has for a password.
  
  In the generator, a field that was ever a password stays masked after such a toggle, and so does the field a page puts in its place to show it. The same fields are masked by `autocomplete`, and tabbing through a masked value in the dashboard no longer turns it into an empty one.
  
  If you have committed a timeline or a spec recorded against a login form, check it for the password, and for the text of a step that typed a user name and a password in one go.
- 2e6496d: Actions scroll in a page that is as big as its window.
  
  With `viewport: null`, and in a browser you attach to, Playwright does not know the size of the page, and HumanJS took that as "nothing to scroll to": the page jumped to an element below instead of scrolling to it, and a drag to a target further down was dropped outside the window. The size is now read from the page.
- fd9255b: Video and GIF exports are correct in the cases where they were not, and a GIF no longer needs gigabytes of memory.
  
  - **`.mp4` works at any size.** H.264 only accepts even sides, so a viewport such as 375×667 failed after the whole session. The last column or row of pixels is now left out; the rest is untouched.
  - **`toVideo()` uses the quality the recording was made with.** It always used `'high'`, so a `'fast'` recording got the slow encode and a `'lossless'` one lost quality. `toVideo(path, { quality })` still wins. If you recorded with another quality and relied on the `'high'` encode, ask for it there.
  - **The file lasts as long as the recording did**, with the bundled ffmpeg 6 and with a recent one from your system alike, and plays at the frame rate it was captured at instead of 25.
  - **A recording that starts by navigating keeps its frames.** Chromium drops a screenshot that a navigation overtakes, or never answers it. The capture waited 30 seconds for it, without taking any other, so a short recording could end with no frames at all. The first picture is now taken before your callback starts, the capture moves on from a stuck one after half a second (longer on a page that is slow), and it takes the last picture again if that was the one that got lost.
  - **"Dropped frames" counts only real losses.** A screenshot that a navigation or the end of the recording overtakes was of a page that is gone, and is no longer reported.
  - **A page can change size while it is recorded.** The part before a `setViewportSize()`, or before you resized the window, was missing from an `.mp4` without a word, and a GIF failed. The video now has room for the largest size, with each one shown whole, at its own scale and in the middle.
  - **An export replaces a file only when it is finished.** One that failed or was interrupted left a short file that plays, or an empty one, where a good one may have been.
  - **Any filename works**, also one with a colon such as `take:1.mp4`, which ffmpeg took for a protocol.
  - **A GIF keeps the colours of its last scene.** Whatever appeared near the end and stayed on screen was left out of the palette and drawn in the nearest colours from earlier on.
  - **Memory.** `toGif()` held every frame uncompressed until the palette was ready. It now goes over the frames twice instead: on a one-minute recording at 1920×1080, ffmpeg's peak went from 8.0 GB to 0.14 GB, in about the same time.
- fd9255b: Recording uses less disk and memory, and leaves nothing behind when it is interrupted.
  
  - A frame identical to the one before it is not stored again, so pauses and dwells no longer fill the disk.
  - When the disk cannot keep up, the frame rate drops. Frames used to queue in memory, at up to 15 MB each.
  - The temp directory is registered for removal as soon as the capture starts, not when the recording is finished, and names the process it belongs to. If that process is killed, as Ctrl-C does, the next recording on the machine deletes it. Directories left by earlier versions do not say whose they are and are not touched: look for `humanjs-capture-*` in your temp directory once and delete them.
- d8f6426: A recording of a browser that is zoomed shows the whole page.
  
  This is about pages as big as their window: `viewport: null`, or a browser that was attached to. Playwright cuts a screenshot out by the size of the page in CSS pixels, which in a zoomed browser are not the pixels of the window. At 125% the right and the bottom were missing from the video, cursor included, and at 80% there was a blank margin.
  
  In Chromium, frames of such a page are now what the window shows, at its full size. They are not off while the page scrolls either, whatever scrolls it, so there the scroll does not wait for them. A screenshot that the flow takes meanwhile does not end up in the recording. One of an element or with a `clip` can still leave a frame that is off, which fewer than one in a hundred did.
  
  You may notice two things in these recordings. The text caret is there, and blinks. And text shows as it does on screen while its font is still loading. Playwright hides the first and waits for the second, and still does for pages with a viewport of their own, and in Firefox and WebKit.
- d8f6426: A recording shows how the flow ended.
  
  The last picture used to be the one that was under way when the flow ended. If the page changed after that one was asked for, as it does when a click opens another page, the recording ended on what was there before. Now there is one more picture at the end, so `human.record()` returns later by the time of one screenshot: about 30 ms on an ordinary page.
  
  A picture from just before the end could also be missing from the video or the GIF. Now it is in the file, which can be about one frame longer than the recording for it.
  
  A video or a GIF shows up to as many different pictures a second as its frame rate. It was 25 at most, so at 30 frames a second one picture in six was left out when the page never stood still.
- d8f6426: A recording no longer flickers while the page scrolls.
  
  A screenshot is of the place the page was at when it was asked for. When the scroll moved on before it was taken, everything in the frame was off by the length of the step, fixed headers included, with a blank strip at the top or the bottom. During `human.scroll()` that was about two fifths to four fifths of the frames, depending on the browser.
  
  Now the scroll and the screenshots take turns. The scroll ends where it would have, and does not take longer; while a video is being recorded it gets there in fewer, longer steps, about 14 to 19 a second with a wheel. The same goes for the scroll that brings a target into view before a click or a drag, and for a finger's swipe. Nothing changes when no video is recorded, and with the mouse a seeded session goes on the same way either way.
  
  A page that jumps by itself, to an anchor for instance, has its frame taken again. While a page keeps moving by itself (`page.mouse.wheel()`, `scroll-behavior: smooth`, a smooth-scrolling library), most frames are still off.
- Updated dependencies [40f0c28]
- Updated dependencies [45628d2]
- Updated dependencies [f765bcf]
- Updated dependencies [4c54575]
- Updated dependencies [7b288d7]
- Updated dependencies [f765bcf]
- Updated dependencies [7b288d7]
- Updated dependencies [4c54575]
- Updated dependencies [276faa7]
- Updated dependencies [ac8e7bd]
  - @humanjs/core@0.9.0

## 0.12.0

### Minor Changes

- ca1fd88: Add `human.emulateMedia(options)`, forwarding to Playwright's `page.emulateMedia`.

  Covers `prefers-reduced-motion`, `prefers-color-scheme`, `forced-colors`, `prefers-contrast` and print media. The reduced-motion path is the motivating case: it cannot normally be exercised without changing an OS setting, so it tends to ship unverified even where it was written carefully — and it fails silently, because the users who depend on it are the least likely to report it.

  Not a humanized action; no plugin events fire and `speed` does not affect it. This brings the library to parity with the `human_emulate_media` MCP tool.

### Patch Changes

- 6cba1e5: Keep recording when a single screenshot fails, instead of losing the whole take.

  The capture loop treated any `page.screenshot()` rejection as terminal: it stopped, captured nothing more, and the export then failed with "No frames were captured". A transient `Page.captureScreenshot` protocol error is ordinary on a page under load — a heavy animation or a font swap is enough to cause one — so recording a real site could fail outright with no useful explanation.

  Transient failures now drop a single frame and the loop continues, matching how a failed frame _write_ was already handled a few lines away. A closed page still stops immediately, and ten consecutive failures still give up rather than spinning at the frame rate forever. The dropped-frame warning is emitted once per run of failures, not once per frame.

## 0.11.0

### Minor Changes

- 36fbfc9: Add `recordReplay(page, timeline, options?)` — replay a recorded `Timeline` against a live page **while capturing frames**, and get back a `Recording` you export with `.toVideo()` / `.toGif()`. It's the timeline twin of `human.record()` (which captures a live callback): same humanized motion, cursor overlay on by default (the video's whole point is to show the cursor move), no `@playwright/test` needed. It returns the `Recording` even if the replay fails partway — the video just stops there. Composes `replayTimeline` + the recorder's frame poller + ffmpeg assembly; no new dependencies.

  `@humanjs/generator` uses it for **Export .mp4 / .gif** buttons in the dashboard: they replay the curated recording in a fresh, capture-free window and write a clean `.mp4` / `.gif` of exactly the flow — no fumbles or thinking pauses — to the working directory. Great for the demo / tutorial-creator audience and side-by-side hero clips. Shares the Run busy-guard (one replay/export at a time) and surfaces failures in the dashboard.

## 0.10.0

### Minor Changes

- 3e5ab52: Add `replayTimeline(page, timeline, options?)` — replay a recorded `Timeline` against a live page, driving it through the same humanized primitives the exported test uses. Runs each event in order, reports per-step pass/fail via an `onStep` callback, and **stops at the first failure** (like a real test). `assert` events are evaluated with plain Playwright APIs (no `@playwright/test` dependency). Supports an `AbortSignal` to cancel an in-flight run, and resolves with a `ReplayResult` (`status`, per-step results, `failedIndex`, `durationMs`). Defaults to `speed: 'human'` with the cursor on, so the replay is watchable.

  `@humanjs/generator` uses it to power a new **Run** button in the dashboard: replay the curated recording in a fresh, capture-free window and see each step go green or red live, with an overall pass/fail banner — closing the record → edit → verify loop. The run is cancellable and never re-records itself.

## 0.9.0

### Minor Changes

- 39d87f3: `generatePlaywrightTest` now renders explicit `assert` timeline events into `@playwright/test` assertions: `{ kind: 'visible' }` → `expect(locator).toBeVisible()`, `{ kind: 'text', value }` → `toHaveText(value)`, `{ kind: 'url', value }` → `expect(page).toHaveURL(value)`. They interleave with actions in recorded order and pull `page` + `expect` into the test automatically. The standalone `generateHumanJS` script export ignores them (a replay script has no `expect`). This lets tooling that builds a `Timeline` (notably `@humanjs/generator`) emit intentional assertions alongside the actions, beyond the ones already derived from reads and captured inputs.
- 39d87f3: Export `generateHumanJS` and `generatePlaywrightTest` from the package root. They turn a `Timeline` (the structured action log from `human.record()` / `rec.toTimeline()`) directly into a runnable HumanJS script or a `@humanjs/playwright/test` spec — the same code the `Recording` exporters emit, now callable on any `Timeline` you construct or load. This is the codegen entry point `@humanjs/generator` builds on, and it's useful standalone for tooling that produces timelines without running a live recording.
- 39d87f3: `createHuman` now installs the visual cursor overlay (`installMouseHelper`) **by default**, so humanized motion is visible in headed runs and recordings without a manual call — exported scripts from `@humanjs/generator` / `Recording.toHumanJS()` now show the cursor when you run them.

  Opt out with `cursor: false` — do this for `speed: 'instant'` / CI, where there's no motion to show and the injected cursor would otherwise land in test DOM and screenshots. Pass an options object (`cursor: { color, size, … }`) to style it. The `@humanjs/playwright/test` fixture opts out automatically in CI (it already runs `instant` there) and shows the cursor on local runs.

  The install is scoped to the session's page, idempotent (a manual `installMouseHelper` or the MCP server's install on top is a no-op), and skipped on page objects that don't support it (so unit-test mocks are unaffected).

- 13ca334: Add `human.selectText(target, options?)` — highlight text inside an element. The cursor moves to the element (humanized), then the text is selected — the "select this" gesture before copying, replacing, or triggering a highlight menu. Selects the element's whole text by default; pass `{ text }` to select just that substring, located inside the element whitespace-tolerantly and mapped to exact offsets (first match, falling back to the whole element if not found) — so it's reproduced by the text itself, not brittle coordinates. In `speed: 'instant'` the cursor motion is skipped; the selection is still applied.

  Mirrored as the **`human_selectText`** MCP tool (with the optional `text` arg), rendered by the recorder code generators (`toPlaywright` / `toHumanJS`), documented in the `@humanjs/skill` primitives table, and backed by a new `'selectText'` `KnownActionType` in `@humanjs/core`. `@humanjs/generator` captures the gesture too: highlighting an element's whole text records a plain `selectText`, and highlighting part of it records `selectText(target, { text })` with the exact substring.

### Patch Changes

- Updated dependencies [13ca334]
  - @humanjs/core@0.8.0

## 0.8.0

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

### Patch Changes

- 8857b00: Ship the MIT `LICENSE` file inside every package tarball. Each package listed `LICENSE` in its `files` array but had no license file in its own directory, so published tarballs omitted it — this adds the file to each package. Also broadens every package's npm keywords for discoverability.

  Tooling (not published): a `check:exports` task runs `publint --strict` on every package in CI, validating the published exports map, `files`, and type fields against the packed output (warnings fail the check).

- Updated dependencies [a0a11c4]
- Updated dependencies [910260f]
- Updated dependencies [8857b00]
- Updated dependencies [f77ca93]
  - @humanjs/core@0.7.0

## 0.7.0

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

## 0.6.0

### Minor Changes

- 4de26ba: `human.click()` and `human.rightClick()` now accept a raw `Point` (`{ x, y }`), not just a selector or `Locator` — matching `move()` and `drag()`, which already did.

  This is the Computer-Use-style fallback: when you can _see_ a control (in a screenshot, say) but have no clean selector for it — icon-only buttons, canvas, SVG, custom widgets — click the visible coordinates directly:

  ```ts
  await human.click({ x: 640, y: 360 }); // humanized walk, then click the point
  await human.rightClick({ x: 640, y: 360 }); // same, context-menu button
  ```

  Element targets are unchanged: the click point is still Gaussian-distributed inside the box, auto-scroll still fires, and the misclick beat still picks a near-miss "outside the box." For a raw `Point`, the exact coordinates are clicked, no auto-scroll (the caller owns the point), and the misclick beat near-misses "around the point" — the same shape `drag` already uses for raw-coordinate endpoints.

  In `speed: 'instant'`, a `Point` dispatches a single `mouse.click()` at the coordinates; element targets keep using Playwright's native `locator.click()`.

  This lands primarily to back `@humanjs/mcp`'s coordinate-click fallback, but it's a coherent library improvement on its own — `click` accepting a `Point` was a gap given `move` and `drag` already did.

- 4de26ba: `Human` now re-exports 12 common Playwright `Page` methods so callers don't have to juggle two surfaces (`human.click` here, `page.screenshot` over there).

  ## What's new

  The re-exports are thin forwards — Playwright's behavior unchanged, just reachable from `human.*`:

  ```ts
  await human.screenshot();
  await human.pageText();
  await human.content();
  await human.url();
  await human.title();
  await human.reload();
  await human.goBack();
  await human.goForward();
  await human.waitForLoadState("networkidle");
  await human.waitForURL("/dashboard");
  await human.setViewportSize({ width, height });
  await human.pdf({ path: "out.pdf" });
  ```

  ## Why these specifically

  The locked principle: **if it's a verb a user or agent performs OR a state read about the current page, it's a candidate. If it's lifecycle, environment setup, or power-user JS, it stays on `page`.**

  That keeps `evaluate`, `exposeFunction`, `addLocatorHandler`, `close`, `context`, `browser`, and the rest of Playwright's lower-level surface where they belong — on `page` — so the `human.*` surface stays focused on "what a user does in a browser."

  ## Plugin observability

  Three of the new methods are navigation actions that fire plugin events: `reload`, `goBack`, `goForward`. `KnownActionType` in `@humanjs/core` is extended with the matching variants so plugins switching on action type get IDE autocomplete.

  The other nine (`screenshot`, `pageText`, `content`, `url`, `title`, `waitForLoadState`, `waitForURL`, `setViewportSize`, `pdf`) are pure forwards — no plugin events, no humanization. They're library-side reads or environment ops, not user actions.

  ## Why now

  These land alongside the `@humanjs/mcp` work — the MCP server exposes the same surface as tools, and having the methods on `human.*` first means the MCP layer is a thin wrapper instead of reaching past `human` into `page` for inspection ops.

### Patch Changes

- Updated dependencies [4de26ba]
  - @humanjs/core@0.6.0

## 0.5.0

### Minor Changes

- 5313f46: Wires up the long-declared `personality.mouse.misclickProbability` knob: actions that commit on a mouse press now occasionally produce a visible "near-miss" wobble before landing on the target.

  The behavior change is in `@humanjs/playwright`. The `@humanjs/core` patch is a JSDoc update on `MouseProfile.misclickProbability` reflecting the now-wired semantics — no API or runtime changes in core.

  When the probability fires for `click`, `rightClick`, either endpoint of `drag` (grab and drop roll independently), or the implicit focus-acquiring click inside `type` / `paste`:

  1. Cursor walks via Bezier path to a near-miss point — 5–15 px outside an edge of the bounding box (element-bound targets) or 5–15 px from the target coordinate in a random direction (raw-`Point` targets, for canvas/SVG drags).
  2. Brief "oh, I missed" dwell (scaled by personality — same shape as the pre-click settle beat).
  3. Cursor walks the small distance to the real commit point.
  4. Click / mousedown / mouseup fires once, on the target.

  **The misclick is visible cursor motion only — no `mouse.click`, `mouse.down`, or `mouse.up` event fires at the off-target coordinates.** That's deliberate: dispatching real clicks just outside the target risks hitting ancestor / sibling elements with their own handlers (a destructive button, a modal trigger, a navigation link). Since we can't reliably detect "does this element have an `addEventListener`-attached handler?" from outside the page, the safe-by-construction design is to never fire an event anywhere we didn't mean to.

  Drag-over events (`dragover`, `dragenter`, `dragleave`) fire on whatever the cursor passes during a drop-side misclick detour, but those events already fire throughout normal drag motion — the misclick just adds a small extra loop, which reads as exploratory cursor behavior.

  ## What changes for callers

  - `human.click('#target')` and `human.rightClick('#target')` may now show a small cursor detour on the way to the click. The action itself still commits at the resolved coordinates with the same button and same assertions.
  - `human.drag('#card', '#slot')` may near-miss the grab, the drop, both, or neither — each endpoint rolls independently. `mousedown` still fires at the resolved `from`; `mouseup` still fires at the resolved `to`.
  - Raw-`Point` drag endpoints (`human.drag({ x, y }, ...)`) also misclick — the near-miss is picked 5–15 px from the coordinate in a random direction.
  - Action duration is slightly longer when the misclick fires (one extra Bezier walk + a short dwell per fired endpoint).
  - `hover`, `move`, `read`, `scroll`, `press` are unchanged.
  - `type` and `paste` keep their typing / insertion behavior exactly. Their implicit focus-acquiring click goes through the normal `click` path, so it can now occasionally near-miss like a bare `human.click` does — but the keystrokes themselves and the resolved focus target are unaffected.

  This is process humanization: how the click / grab / drop happened differs, not what got clicked or where it landed. Personality controls the _rate_ of near-misses (precise: 0.001, careful: 0.01, fast: 0.005, distracted: 0.05); the per-action behavior is the same shape across all personalities. Drag's effective miss rate is ~2× the per-roll value because both endpoints roll independently — realistic, since drag is two cognitive moments (grab and drop).

  ## What stayed the same

  - The `misclickProbability` field was already declared on `MouseProfile` and set on all four presets — it just never fired. This release wires it up.
  - The preset values are unchanged.
  - All other behavior (auto-scroll, hover dwell, action timeline, plugin events) is unchanged. The misclick is a sub-step of the `'click'` action — it doesn't emit its own timeline event.

  ## Override

  If you specifically want to disable the near-miss (e.g. for tightly-timed assertions where the extra detour matters):

  ```ts
  const human = await createHuman(page, {
    personality: {
      extends: "careful",
      mouse: { misclickProbability: 0 },
    },
  });
  ```

  Or set it higher than the preset for stronger humanization signal in demos. The field is part of the public `MouseProfile` type.

  ## Edge cases

  - **Cursor already on the target.** When the action starts with the cursor already inside the target's bounding box (or within a few pixels of a raw-Point target), the near-miss beat is suppressed. A real user doesn't aim away from a button they're already hovering — the misclick is fundamentally an approach pattern, so no approach means no overshoot. The probability roll still happens (so RNG state stays seed-deterministic), but the beat itself is skipped. This catches the case where the user scrolled into the element, where the previous action left the cursor on the target, or any other "already there" scenario.
  - **Targets at the viewport edge:** if the candidate misclick point would land off-screen, the misclick is skipped for that action (rather than producing a "near-miss" that gets clamped back onto the target).
  - **Determinism:** same seed produces the same misclick decisions and same misclick coordinates. Misclick fires/skips deterministically per seed, like every other humanization knob.

  ## Note for snapshot-style tests

  Wiring `misclickProbability` into the mouse path consumes one RNG value per misclick decision — once per `click` / `rightClick` action, and twice per `drag` (one per endpoint). Existing seeded sessions will produce **different intermediate cursor coordinates** after upgrade — even when no misclick fires — because downstream RNG state is shifted by those consumers.

  Action outcomes (click coordinates, mousedown / mouseup positions, the resolved button, the target element) are unchanged. Only tests snapshotting the exact mouse-move sequence against a seed will need to refresh their snapshots. Tests asserting page state, form values, or action results (the typical kind) are unaffected.

- 9831727: Implements the primitives that CLAUDE.md's public API shape advertised but the codebase didn't yet ship — closing the documentation/reality gap on `@humanjs/playwright`'s Human surface — plus a new `move()` primitive for pure positional cursor motion:

  ```ts
  await human.rightClick("#card"); // context menu
  await human.hover('button[aria-label="Help"]'); // hover without clicking
  await human.move({ x: 600, y: 400 }); // pure positioning (canvas, dead space, cinematic beats)
  await human.move("#anchor"); // or to an element, no settle dwell
  await human.drag("#card-1", "#slot-3"); // selector → selector
  await human.drag("#slider", { x: 400, y: 220 }); // selector → point
  await human.paste("#code-editor", longString); // Cmd-V style, no per-key timing
  await human.shortcut("Mod+S"); // cross-platform Save
  await human.shortcut("Cmd+Shift+P"); // literal Meta+Shift+P
  await human.shortcut("Control+C"); // literal Ctrl+C (works on Mac too)
  await human.shortcut("Enter"); // single key
  ```

  ## What's new

  - **`human.rightClick(target)`** — same Bezier path + hover-dwell as `click()`, dispatches with `button: 'right'`.
  - **`human.hover(target)`** — moves the cursor along a humanized path and settles, no click. Includes a post-arrival dwell to let hover-state UI fire (tooltips, dropdowns). Element-bound.
  - **`human.move(target)`** — pure positional cursor motion. Accepts `Locator | string | Point`. No settle dwell, no element interaction. Distinct from `hover`: `hover` is "hover an element so hover UI fires," `move` is "place the cursor here." Use `move` for canvas/SVG/dead-space positioning, pre-shortcut placement, or cinematic beats.
  - **`human.drag(from, to)`** — humanized motion to `from`, mouse-down, second humanized path to `to` with the button held, mouse-up. Both endpoints accept `Locator | string | Point` — the `Point` form is essential for canvas/SVG/slider drags where the destination isn't a DOM element.
  - **`human.paste(target, value)`** — drives an implicit click to focus (same pattern as `type`), then dumps the value via `page.keyboard.insertText`. The Cmd-V semantic — fast, no per-character rhythm. The implicit click is a sub-step of the paste action, same as `type`'s.
  - **`human.shortcut(chord)`** — keyboard chord dispatcher with platform-aware `Mod` token. Detailed modifier rules in the JSDoc; new `'shortcut'` action type emitted to plugins with the original chord string in `params`. Does **not** move the cursor — keyboard shortcuts dispatch against focus, not cursor position. Compose with `click`/`hover`/`move` when you need both.

    **Typed chord parameter.** `chord` is a `Shortcut` — a template-literal union of every (canonical) modifier × key combination up to two modifiers. IDEs autocomplete valid chords as you type (`'Mod+S'`, `'Cmd+Shift+P'`, `'Ctrl+Alt+Delete'`), and **invalid modifiers are caught at compile time**: `'Mosd+S'` and `'Hyper+S'` are TypeScript errors, not runtime errors. The escape hatch lives on the key portion only — uncommon keys (`'Mod+BracketLeft'`, `'Mod+NumpadAdd'`, locale-specific keys) still typecheck under a known modifier. 3+ modifier chords (`'Ctrl+Shift+Alt+X'`) typecheck through the same key-side escape hatch; the cap at two literal modifiers is a TypeScript size-of-union constraint, not a runtime limit. Lowercase modifiers (`'mod+s'`) and bare uncommon keys without a modifier (`'BracketLeft'` alone) are TS errors too — runtime still accepts them, but the type steers toward canonical form for codebase consistency.

  ## New public types

  - **`Shortcut`** — the typed chord union used by `human.shortcut(chord)`. Importable for users typing chord strings in their own helpers / config.
  - **`ShortcutModifier`** — the canonical-case modifier names (`'Mod'`, `'Cmd'`, `'Ctrl'`, `'Alt'`, `'Shift'`, …). Plus aliases (`'Command'`, `'Control'`, `'Option'`, `'Win'`, `'Super'`, `'CmdOrCtrl'`).
  - **`ShortcutKey`** — the canonical bare-key set (`'A'`–`'Z'`, `'0'`–`'9'`, `'F1'`–`'F12'`, `'ArrowUp'`, `'Enter'`, etc.). Uncommon keys go through the `Shortcut` union's key-side escape hatch.
  - **`MouseTarget`** — `Locator | string | Point`. Used by `human.move()` and `human.drag()`. Was internal-only before this release; now exported so users can type local variables to that shape without a deep import.

  ## Modifier semantics for `shortcut`

  | Token                                    | Resolves to                          | Notes                                                                                               |
  | ---------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------- |
  | `Mod`, `CmdOrCtrl`                       | `Meta` on macOS, `Control` elsewhere | The right token for cross-platform app shortcuts                                                    |
  | `Cmd`, `Command`, `Meta`, `Win`, `Super` | `Meta` keycode                       | Literal — does **not** auto-translate to Control. Same physical key on every OS                     |
  | `Ctrl`, `Control`                        | `Control` keycode                    | Literal — stays Control on every platform, so Mac-specific things like terminal `Ctrl+C` still work |
  | `Alt`, `Option`, `Opt`                   | `Alt` keycode                        | Literal                                                                                             |
  | `Shift`                                  | `Shift` keycode                      | Literal                                                                                             |

  Case-insensitive on both modifiers and key names. Invalid modifiers throw with a useful error message listing the valid options.

  ## Internal refactor

  `executeClick` now accepts an optional `{ button }` option (used by both `human.click` and `human.rightClick`); previously the button was hardcoded. The mouse executor extracts a `moveToTarget` helper shared between click and hover, and a `resolveTargetPoint` helper (renamed from the internal `resolveDragTarget`) that handles selector/Locator/Point endpoints for both `drag` and `move`. The Human factory introduces a `mouseCtx()` accessor so every mouse primitive reads from the same `lastMousePosition` closure — successive actions chain off where the cursor actually was, including across the new primitives.

  ## Quality

  - 167 playwright unit tests (was 123) — 44 new tests covering the six primitives, their event emission, instant-mode bypass paths, and edge cases.
  - `resolveChord` is exported for the test suite; 17 of those new tests are pure-function coverage of the parser (platform mapping, aliases, case-insensitivity, error paths).
  - 10 integration tests still green. Lint + typecheck clean.

  ## Migration

  None — all five methods are net-new on the `Human` interface. No existing behavior changes. The `executeClick` signature gained an optional third argument (`ClickOptions`); the previous two-argument call sites continue to work unchanged.

- 87bbb59: **Breaking:** `human.shortcut(chord)` is renamed to `human.press(key)` — `shortcut('Tab')` always typechecked, but the name read wrong for single keys. `press` is what Playwright's own `keyboard.press()` does, and reads naturally for both bare keys and chords.

  ```ts
  // Before
  await human.shortcut("Mod+S");
  await human.shortcut("Enter"); // worked, but the name read wrong

  // After
  await human.press("Mod+S"); // chord
  await human.press("Tab"); // bare key — what `shortcut('Tab')` always meant
  await human.press("Enter");
  await human.press("Escape");
  ```

  ## Why

  A single key like `Tab` isn't a "shortcut," and forcing users through `human.shortcut('Tab')` was a real readability smell. `press` matches Playwright's own `keyboard.press()` — one method that accepts either a bare key or a `Modifier+Key` chord — and removes the API duplication.

  ## What changed

  | Old                                                     | New                                  |
  | ------------------------------------------------------- | ------------------------------------ |
  | `human.shortcut(chord)`                                 | `human.press(key)`                   |
  | `Shortcut` type                                         | `KeyOrChord`                         |
  | `ShortcutKey` type                                      | `KeyName`                            |
  | `ShortcutModifier` type                                 | `KeyModifier`                        |
  | `ShortcutResult` type                                   | `PressResult`                        |
  | Action params `{ type: 'shortcut', params: { chord } }` | `{ type: 'press', params: { key } }` |
  | Runtime error: `"Invalid shortcut modifier: ..."`       | `"Invalid key modifier: ..."`        |

  ## Type behavior

  `KeyOrChord` is fully enumerated — `KeyName | ${KeyModifier}+${KeyName} | ${KeyModifier}+${KeyModifier}+${KeyName}` — so every `Modifier+Key` combination is an autocomplete-able literal. Type `'Shift+'` in your IDE and you get the full `Shift+A`, `Shift+B`, …, `Shift+Tab` list as completions.

  ```ts
  await human.press("Tab"); // ✓ autocompletes from KeyName
  await human.press("Mod+S"); // ✓ autocompletes from Modifier × KeyName
  await human.press("Shift+ArrowDown"); // ✓
  await human.press("Mod+Shift+P"); // ✓ two-modifier chord
  await human.press("Mosd+S"); // ✗ TS error — modifier closed set
  await human.press("Hyper+S"); // ✗ TS error
  await human.press("BracketLeft"); // ✗ TS error — outside KeyName
  ```

  **Escape hatch.** Uncommon keys (`'BracketLeft'`, `'NumpadAdd'`, locale keys) and 3+ modifier chords (`'Ctrl+Shift+Alt+K'`) need a cast at the call site — the runtime parser handles them, the type just doesn't enumerate them:

  ```ts
  await human.press("Mod+BracketLeft" as KeyOrChord);
  await human.press("Ctrl+Shift+Alt+K" as KeyOrChord);
  ```

  We tried a `(string & {})` escape hatch on the key portion of chords to make these work without a cast, but the cost was unacceptable: any `(string & {})` member in the union collapses TypeScript's template-literal IntelliSense to a single wide template, so completions for `'Shift+...'` / `'Mod+...'` disappear entirely. Autocomplete for the 95% case is the killer feature; the cast for rare keys is a worthwhile trade.

  ## Migration

  Most call sites are a pure rename:

  ```diff
  - import { type Shortcut } from '@humanjs/playwright';
  + import { type KeyOrChord } from '@humanjs/playwright';

  - await human.shortcut('Mod+S');
  + await human.press('Mod+S');

    // Plugin handler — silent failure mode without this update:
  - if (action.type === 'shortcut') { console.log(action.params.chord); }
  + if (action.type === 'press') { console.log(action.params.key); }
  ```

  **Stricter type — note for uncommon-key chords.** The old `Shortcut` type included a `(string & {})` escape hatch on the key portion of chords, so `human.shortcut('Mod+BracketLeft')` typechecked without a cast. `KeyOrChord` is fully enumerated for IntelliSense (so `'Shift+'` autocompletes every `Shift+<key>` combo), and the trade-off is that uncommon-key chords now need an explicit cast:

  ```diff
  - await human.shortcut('Mod+BracketLeft');
  + await human.press('Mod+BracketLeft' as KeyOrChord);

  - await human.shortcut('Ctrl+Shift+Alt+K');
  + await human.press('Ctrl+Shift+Alt+K' as KeyOrChord);
  ```

  If you have a lot of these in one codebase, a tiny local helper keeps the cast contained:

  ```ts
  const press = (k: string) => human.press(k as KeyOrChord);
  await press("Mod+BracketLeft");
  ```

  `@humanjs/core`'s `KnownActionType` swapped `'shortcut'` for `'press'` to match. The `(string & {})` widening on `ActionType` means custom adapters emitting `'shortcut'` still typecheck against the loose form, but they won't autocomplete and they won't match `action.type === 'press'`-style plugin handlers.

- 444a4d3: `human.type()` now clicks the target before typing in humanized speed modes (`'human'` and `'fast'`).

  Previously, `human.type(selector, value)` called `locator.focus()` directly — a programmatic focus with no cursor motion. A real user doesn't teleport-focus a field; they move their cursor to it and click. The new behavior moves the cursor along a Bezier path to the input, clicks it (which triggers a real focus event via the click), then types.

  ```ts
  await human.type("#email", "demo@humanjs.dev");
  //  → cursor moves to #email
  //  → click event fires (focuses the input naturally)
  //  → typing proceeds with realistic per-key rhythm
  ```

  The implicit click is a sub-step of the type action — **not** its own timeline event. `human.type()` still emits exactly one `'type'` event, the same way `human.click()` already does an implicit hover-before-click motion without emitting a separate `'hover'` event. This keeps timelines compact and the `toHumanJS()` exporter round-trip clean: `[type]` → `human.type(s, v)` → click+type on replay.

  **Skipped when:**

  - `speed: 'instant'` — the whole point of instant mode is to bypass humanization for fast CI runs.
  - The value is empty — no typing to set up, no click needed.

  **Migration**: code that called `human.type(selector, value)` and depended on the cursor staying put will see the cursor move to the input. To opt out of cursor motion entirely for a typing action, use `speed: 'instant'` (bypasses all humanization) or call `page.locator(selector).fill(value)` directly — `@humanjs/playwright` re-exports the Playwright primitives, so no second import is needed.

### Patch Changes

- c953630: Mouse primitives now auto-scroll the target into view before interacting with it.

  Before this fix, `human.click('#below-the-fold')` (and the same for `hover`, `rightClick`, `drag`, `type`, `paste`, `move`) read the element's viewport-relative bounding box and fed those coordinates straight into `page.mouse.move/click`. When the element lived below the fold, the resolved `y` exceeded the viewport height and the mouse dispatched off-screen — the click silently missed and the test failed in a confusing way several actions later.

  The fix lives in the shared locator resolver: when the box's center isn't inside the viewport, the resolver triggers a humanized scroll first (or `scrollIntoViewIfNeeded` in `speed: 'instant'` mode), then re-reads the box. `block: 'center'` lands the target in the middle of the viewport — the position from which a real user would actually look at and interact with an element. Earlier iterations used `'nearest'` (minimum-scroll), but that left the target clinging to the viewport edge, which read as robotic. Raw `Point` targets (`human.drag({ x, y }, ...)`, `human.move({ x, y })`) bypass auto-scroll entirely; explicit coordinates are the caller's responsibility.

  This matches what Playwright's own `locator.click()` does internally — every previous `Human` action that went through Playwright's actionability checks already auto-scrolled. The bug was specific to our humanized paths reading coordinates without the same guard.

- 7e0194c: `drag` is more robust against Chrome's native edge-scroll-during-drag behavior, fixing two related cases where the page would scroll wildly mid-drag.

  ## What's fixed

  **1. Mixed-endpoint drags now stay geometrically consistent across auto-scroll.** When a drag is from an element to a raw `Point` (`human.drag('#slider-thumb', { x, y })`) and the element auto-scrolls into view, the raw `Point` now shifts by the same scroll delta. This preserves the "same visual position" relationship the caller intended — callers usually compute raw Points from element positions they see right now, so when the page scrolls during resolution, the Point should follow. Otherwise a horizontal slider drag silently becomes diagonal as soon as the thumb auto-scrolls and the raw Point stays put — and the cursor walking off-viewport then triggers native edge-scroll.

  **2. Element×element drags pre-scroll when the Bezier curve would extrude.** Both endpoints might be individually in-viewport (so per-endpoint auto-scroll didn't fire), yet the curve between them — control points perpendicular-offset by up to `distance × curvature` — can pop out while the mouse button is held. The library now computes a conservative bounding box for the path (the from→to line inflated by `distance × curvature` on each side) and, if it exceeds the viewport, pre-scrolls just enough plus a 20 px safety margin to bring it back inside.

  ## How it composes

  The resolve-time shift runs first (any auto-scroll from `readBoxWithAutoScroll` shifts raw Points by its delta). Then the curve-aware check runs for element×element drags. In practice these two cover the realistic cases:

  | Drag shape            | Behavior                                                                                                                                                                        |
  | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | element → element     | Resolve-time auto-scroll if either is off-viewport, plus curve-aware pre-scroll if the curve still wouldn't fit                                                                 |
  | element → raw Point   | Resolve-time auto-scroll for the element brings it in view; raw Point shifts by the scroll delta; drag stays geometrically consistent                                           |
  | raw Point → element   | Symmetric                                                                                                                                                                       |
  | raw Point → raw Point | No auto-scroll (caller owns both coordinates) — the curve-aware check doesn't fire either, because any additional scroll would shift both points further and chase its own tail |

  ## Examples

  **The slider case** (the motivating example): `human.drag('#slider-thumb', { x: 800, y: thumb.y + 11 })` where the thumb is below the viewport now works without an explicit pre-scroll. The thumb auto-scrolls into the viewport center, the raw Point's y shifts by the same delta to stay aligned with the (now-centered) thumb, and the drag walks horizontally as the caller intended.

  **Element×element near an edge**: dragging a card from a slot near the viewport bottom to another nearby slot now pre-scrolls before mousedown when the path would dip out of viewport. Previously this triggered edge-scroll mid-drag and walked the page hundreds of pixels.

  ## Determinism

  The scroll fires deterministically based on resolved endpoint coordinates, personality curvature, and viewport size — same seed produces the same scroll decision. After the scroll, element endpoints are re-resolved (one extra Gaussian per element-bound endpoint) and raw Points are arithmetically adjusted (no extra RNG). Seeded sessions that previously triggered no scroll and now do will see different downstream cursor coordinates; action outcomes (mousedown / mouseup positions, target elements) are unchanged.

  ## Skipped automatically

  - `speed: 'instant'` (whole humanized drag path is bypassed).
  - Both endpoints raw `Point` with curve overflow — there's no scroll position that helps, since shifting both points by the scroll delta just lengthens the drag in the new viewport.

- ce172e2: Personality-driven click placement: `MouseProfile` now includes `clickSpread`, controlling how far click points scatter from the target's center.

  Previously, every personality used a hardcoded `1/8` spread inside `pickClickPoint`. `careful` and `distracted` clicked buttons identically — broke the personality contract harder than the typing rhythm or scroll cadence differences mattered. Now each preset has its own value:

  | Personality  | `clickSpread` | What it looks like                                                                          |
  | ------------ | ------------- | ------------------------------------------------------------------------------------------- |
  | `precise`    | `0.10`        | Tightest cluster near center — expert-user aim.                                             |
  | `careful`    | `0.125`       | Slight scatter — same as the previous global default, no behavior change for default users. |
  | `fast`       | `0.15`        | Noticeable scatter — Fitts's Law: speed trades against precision.                           |
  | `distracted` | `0.17`        | Loosest of the four — eye-drift clicks.                                                     |

  The math: σ = `box.dimension × clickSpread`, separately for X and Y. The result is clamped to the box, so values above ~0.5 start hitting edges constantly (and the presets stay well below that).

  `blend()` interpolates `clickSpread` linearly, same as every other personality knob.

  **Migration**: custom personalities built with `extends` continue to inherit the preset's value automatically. Personalities built from scratch (no `extends`) need to set `mouse.clickSpread` explicitly — the field is required. A safe default is `0.125` (the previous global behavior).

- Updated dependencies [5313f46]
- Updated dependencies [ce172e2]
- Updated dependencies [94f13b3]
- Updated dependencies [87bbb59]
  - @humanjs/core@0.5.0

## 0.4.0

### Minor Changes

- bab5e49: Add humanized session recording — capture a slice of a Playwright session as mp4 or webm, plus a structured JSON action timeline.

  ```ts
  import {
    chromium,
    createHuman,
    installMouseHelper,
  } from "@humanjs/playwright";

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();
  await installMouseHelper(context);

  const human = await createHuman(page);

  const rec = await human.record(async () => {
    await human.click("#login");
    await human.type("#email", "demo@humanjs.dev");
  });

  await rec.toVideo("demo.mp4");
  await rec.toTimeline("demo.json");
  await browser.close();
  ```

  New public surfaces:

  - **`human.record(cb)`** — records the wall-clock window of the callback by polling `page.screenshot()` at the target FPS and writing each frame to a temp directory. Returns a `Recording`. Supports `{ video: false }` for timeline-only mode (zero capture overhead) and `{ quality: 'fast' | 'standard' | 'high' | 'lossless' }`.
  - **`Recording`** — class with `toVideo(path, options?)` (ffmpeg-assembled mp4/webm with quality presets and ffmpeg knob overrides), `toTimeline(path)` (structured JSON), and `.timeline` (in-memory). All exporters are repeatable; captured frames live until `dispose()` (or until the sweep-on-exit handler cleans them at process end — see the toGif changeset for the lifecycle details).
  - **`Timeline`** + **`TimelineEvent`** — public schema for the captured action timeline, versioned at `1`. Intended for observability pipelines, replay infrastructure, and debugger UIs.
  - **Re-exports**: `chromium`, `firefox`, `webkit`, `Browser`, `BrowserContext`, `Page`, `Locator`, `LaunchOptions`, `BrowserContextOptions`, `ElementHandle` from Playwright — so users have a single import surface for the integration's common case.

  `installMouseHelper` also got a robustness fix: the visible cursor now survives `page.setContent()` (which Playwright doesn't treat as a navigation, so `addInitScript` doesn't fire). The helper now also re-injects on every `domcontentloaded` event, and the in-page idempotency guard checks for the cursor DOM element instead of a window flag (the window persists across `setContent` but the element doesn't).

  For a one-call API that owns the entire browser/page lifecycle, see [`@humanjs/recorder`](../recorder).

- bab5e49: `human.read()` now defaults `withMotion` to `true` (was `false`).

  The cursor scans across the target's bounding box while the dwell elapses by default — "reading" implies looking, and looking implies motion. The opt-in semantics felt backwards: every demo and most user code was passing `{ withMotion: true }`, and skipping it produced an invisible "just sleep" that looked broken in recordings.

  Pass `{ withMotion: false }` to skip motion when you only care about the temporal pattern — typical AI-agent use case where the cursor position is irrelevant:

  ```ts
  // Default — cursor traces the passage during the dwell
  await human.read(".passage");

  // Opt-out — just the dwell, no cursor motion
  await human.read(".passage", { withMotion: false });
  ```

  **Migration note**: code that called `human.read(selector)` and depended on the cursor staying put will see the cursor scan across the target. Add `{ withMotion: false }` to restore the previous behavior.

- bab5e49: Add `Recording.toGif(path, options?)` for animated-GIF export, and make exporters repeatable.

  ```ts
  const rec = await record({ output: "demo.mp4" }, async (human) => {
    await human.goto("https://humanjs.dev");
    await human.click("#cta");
  });
  await rec.toGif("demo.gif", { fps: 15, width: 720 });
  await rec.toTimeline("demo.json");
  await rec.dispose();
  ```

  Palette-optimized GIF output (per-recording `palettegen` + `paletteuse`, Bayer dither) so README/PR/Slack-embedded GIFs stay sharp at small file sizes. `record()` from `@humanjs/recorder` auto-dispatches to `toGif` when `output` has a `.gif` extension.

  `Recording.toVideo()` and `Recording.toGif()` are now **repeatable and interleavable** — they read the captured frames, they don't consume them. Captured frames are swept automatically by a `process.on('exit')` handler installed on first use, so casual scripts don't need to call `dispose()` at all. For predictable mid-process cleanup (long-running services, batch jobs), call `await rec.dispose()` explicitly, or use `await using rec = await record(...)` (TS ≥ 5.2 / Node ≥ 20.4) — `Recording` implements `Symbol.asyncDispose`.

  Previously each exporter was single-use and the two were mutually exclusive — that was an over-eager cleanup choice, not a real constraint.

  Also fixes a timeline-fidelity bug: `human.sleep(ms)` now emits a `'sleep'` action through the plugin / recording pipeline (added to `KnownActionType` in `@humanjs/core`). Previously, pauses were invisible to the recorded timeline, which would have broken upcoming exporters (`toPlaywright`, `toHumanJS`) that replay timelines.

- bab5e49: Add a `sleep(ms)` helper — exported from `@humanjs/core` and re-exported from `@humanjs/playwright`, plus available as a method on the `Human` instance for users who already have one in scope.

  ```ts
  // Standalone import — works without a Human session
  import { sleep } from "@humanjs/playwright";
  await sleep(800);

  // Or via the Human instance — no extra import needed when you have one
  const human = await createHuman(page);
  await human.click("#start");
  await human.sleep(400);
  await human.type("#email", "demo@humanjs.dev");
  ```

  Trivial implementation (`new Promise((r) => setTimeout(r, ms))`) but exported because it shows up in every demo and most user code that paces humanized actions for visual demos or recordings. Playwright's own `page.waitForTimeout()` is the alternative but Playwright's docs discourage it; an explicit `sleep` makes the intent clearer.

  **Not humanized**: `human.sleep(ms)` is a raw setTimeout — not scaled by personality or speed mode, and no plugin events fire. Use it for generic pacing between humanized actions. If you want delays that scale with personality, the per-action `dwell` settings (`preClickMs`, `postActionMs`) and the personality's `speed` multiplier handle that automatically inside the humanized primitives.

### Patch Changes

- bab5e49: Two hardening fixes surfaced during branch review of the recorder pillar:

  - **`installMouseHelper(target)` is now idempotent.** A second call on the same `Page` or `BrowserContext` is a no-op instead of stacking duplicate `domcontentloaded` and `'page'` listeners. The in-page DOM guard already made the install script itself a no-op, but the listener accumulation meant N round-trips to the browser per navigation after N installs. Now an early-return guard (via `Symbol.for('@humanjs/playwright:mouse-helper:installed')` stashed on the target) skips repeat work.

  - **Capture loop write failures no longer poison the queue.** Previously, a single failed `writeFile` (e.g. disk pressure mid-recording) would reject every subsequent write via promise-chain propagation, which in turn made `human.record()`'s `abort()` path throw before its `rm()` cleanup — leaking the temp directory and masking the original error. Each write now fails independently: one frame is dropped, a warning is logged, and the rest of the capture + cleanup proceeds normally. The chain (`pendingChain`) was replaced with an array fed to `Promise.allSettled` in the loop's settle step.

  Neither fix changes the public API. They make existing behavior robust under failure conditions that were unlikely but unrecoverable.

- Updated dependencies [bab5e49]
- Updated dependencies [bab5e49]
  - @humanjs/core@0.4.0

## 0.3.0

### Minor Changes

- 52103df: Add `human.scroll(target?, options?)` — the scroll pillar, built on top of `planScroll` from `@humanjs/core`.

  ```ts
  await human.scroll(); // 'natural': one viewport
  await human.scroll("top"); // back to the top
  await human.scroll("end"); // all the way down
  await human.scroll("#pricing"); // selector
  await human.scroll(locator); // Locator
  await human.scroll({ by: 480 }); // relative offset
  await human.scroll({ to: 1200 }); // absolute position
  await human.scroll("#card", { axis: "x" }); // horizontal
  await human.scroll("#row", { within: ".scroller" }); // inside a container
  await human.scroll("#hero", { block: "nearest" }); // minimum scroll
  await human.scroll("#testimonials", { overshoot: true }); // force overshoot
  ```

  Routes between window and container, X and Y axis. Window scrolls dispatch real `page.mouse.wheel()` events so page-level wheel listeners fire. Container scrolls assign `scrollLeft` / `scrollTop` directly because Playwright's wheel doesn't reliably route into nested overflow scrollers.

  `block` mirrors `Element.scrollIntoView({ block })`: `'start'` (default), `'center'`, `'end'`, and `'nearest'` — `'nearest'` does the minimum scroll, no-opping if the element is already fully visible along the chosen axis.

  Returns `ScrollResult` with `{ from, to, distance, durationMs }` so observers know where the scroll landed. Each scroll flows through the plugin pipeline as `{ type: 'scroll', params: { target } }`.

  `speed: 'instant'` bypasses the planner and uses Playwright's native scroll. In `human` and `fast` modes, scrolls are deterministic given a session seed.

  New public exports: `ScrollTarget`, `ScrollOptions`, `ScrollResult` (plus a re-export of `ScrollProfile` from `@humanjs/core`).

### Patch Changes

- Updated dependencies [52103df]
  - @humanjs/core@0.3.0

## 0.2.0

### Minor Changes

- cce64bf: Add `human.click(target)` — the first real humanized action.

  Resolves a selector string or `Locator`, picks a Gaussian-distributed point inside the target's bounding box, generates a Bezier path from the current mouse position to it, applies the `humanizePath` post-processor for bell-curve velocity and sub-pixel jitter, walks the mouse along the path with timing scaled by `Personality.mouse.travelTimeMs` and the session's `speed` mode, then clicks.

  `speed: 'instant'` bypasses all humanization and uses Playwright's native `locator.click()`.

  Click actions flow through the plugin pipeline as `{ type: 'click', params: { target } }`, with `onError` notified before the error re-throws.

  Coming next on this branch: hover-before-click micro-pause and the `overshoot` + `misclick` realism layers.

- cce64bf: Wire up `Personality.dwell.preClickMs` and `Personality.dwell.postActionMs` in `human.click()`.

  After the mouse settles on the target — before the click — a humanized session now pauses for `preClickMs` (with `preClickJitter` randomization). After the click resolves, it pauses again for `postActionMs`. Both dwells are scaled by `Personality.speed` and the global speed mode; `speed: 'instant'` skips both.

  This closes the gap the API doc comment hinted at:

  ```ts
  await human.click(selector); // hover, micro-move, click
  //       ↑ now actually happens
  ```

  Different personalities feel measurably different now: `careful` settles for ~120ms before clicking, `distracted` for ~200ms, `precise` for ~80ms. None of those involved code changes — they were already in the preset definitions, just unused until this PR.

- cce64bf: Refinements to `human.click()` from branch review:

  - **New**: `CreateHumanOptions.initialMousePosition` — set the starting cursor position when you've already moved the cursor before creating the session. Defaults to `{ x: 0, y: 0 }`.
  - **Fix**: In `speed: 'instant'`, the bounding box is now read before the click. Previously, if the click navigated away or unmounted the element, the post-click `boundingBox()` would return `null` and the recorded position fell back to the stale `lastMousePosition`.
  - **Fix**: Mouse position commits before the click side-effect. Consecutive clicks now stay continuous even if a click throws (page closed, target removed mid-flight) — previously the next click's path would start from the previous position instead of the failed target.

### Patch Changes

- cce64bf: Add `bezierPath()` for humanized mouse trajectories.

  Produces cubic-Bezier paths with control points offset perpendicular to the start→end line, scaled by `Personality.mouse.curvature`. Deterministic given a seeded `Rng` — same seed produces identical coordinates on every run and every platform.

  The function lives in `@humanjs/core` so future adapters (`@humanjs/puppeteer`, etc.) can reuse it without duplication. `@humanjs/playwright` re-exports it for convenience: `import { bezierPath } from '@humanjs/playwright'`.

  Math adapted from [ghost-cursor](https://github.com/Xetera/ghost-cursor) (MIT, © 2020 Xetera). See `THIRD_PARTY_NOTICES.md` at the repo root for full attribution. Coming next: velocity profiling, micro-jitter, and the `click()` action that consumes this.

- cce64bf: Add `humanizePath()` post-processor for realistic mouse trajectories.

  Takes a raw Bezier path and applies two transformations:

  - **Velocity profile** — resamples the path with a smoothstep-warped arc length, producing the bell-shaped velocity curve observed in human motor studies (small steps at the endpoints, large steps in the middle).
  - **Micro-jitter** — adds Gaussian sub-pixel noise to interior points, simulating natural hand tremor. Endpoints stay exact so click targets land cleanly.

  Both transforms are deterministic given a seeded `Rng`. The individual transforms (`applyVelocityProfile`, `applyMicroJitter`) are also exported for composition or advanced use.

  Coming next: the `click()` action that consumes Bezier path + `humanizePath` to produce visible humanized motion.

- Updated dependencies [cce64bf]
- Updated dependencies [cce64bf]
  - @humanjs/core@0.2.0

## 0.1.0

### Minor Changes

- 936e44a: Initial scaffold of `@humanjs/playwright`.

  Exports `createHuman(page, options)` — a factory that wraps a Playwright `Page` with a humanized session bound to a personality, seeded RNG, speed mode, and a plugin pipeline.

  Re-exports the public API of `@humanjs/core` so consumers have a single import surface: `import { createHuman, blend, careful, ... } from '@humanjs/playwright'`.

  Ships one action (`goto`) end-to-end through the plugin pipeline. The wiring is complete and ready for `click`, `type`, `scroll`, and the rest of the v1 primitives to land in subsequent releases.

### Patch Changes

- Updated dependencies [d48f654]
- Updated dependencies [2561c53]
- Updated dependencies [2d76237]
- Updated dependencies [bb74f65]
- Updated dependencies [c4dd128]
  - @humanjs/core@0.1.0
