---
"@humanjs/playwright": minor
---

`recording.toHumanJS(path, { flow: true })` writes the session as a flow for the `humanjs` command: a file that exports the actions and leaves the browser to `npx @humanjs/cli run`. It needs nothing installed next to it, and every flag of the command applies. Without the option it is still the standalone script that opens its own browser. `generateHumanJS(timeline, { flow: true })` returns the same as text.
