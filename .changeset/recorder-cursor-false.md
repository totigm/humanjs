---
"@humanjs/recorder": patch
---

`record({ cursor: false })` now actually records without the cursor overlay.

`record()` installs the overlay on the browser context and correctly skipped that for `cursor: false` — but then created its `Human` without passing the option on, and `createHuman` installs an overlay of its own by default. The cursor came back on the page that had asked to be kept clean.

The integration test for this has existed since the option shipped. It was never run: CI had no browser. It runs now.
