---
"@humanjs/playwright": minor
---

A recording holds everything a replay needs, and exports only claim what was seen.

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
