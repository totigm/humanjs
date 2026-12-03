---
"@humanjs/cli": patch
---

A first run on a fresh machine works instead of crashing.

npm cannot ship a browser, so on a machine that has never run Playwright, `npx @humanjs/cli demo <url>` used to exit with Playwright's "Executable doesn't exist" box and a stack trace. It now says in one line that it is fetching Chromium, downloads the build the bundled Playwright expects, and runs the command. `HUMANJS_AUTO_INSTALL=false` turns the download off and prints the install command instead, as in `@humanjs/mcp`.

Two other first-run failures now end in a sentence and a command rather than a trace:

- **No display** (CI, containers, SSH): the same command with `--headless`, plus `--record tour.gif` for a `demo` that would otherwise show nothing. It never switches to headless silently.
- **Missing system libraries** on a bare Linux image: the `install-deps` command, with `sudo` when it needs it.

Applies to every command. A failure after the browser is open is the flow's own and is reported as before, never retried.
