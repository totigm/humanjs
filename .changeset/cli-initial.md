---
"@humanjs/cli": minor
---

Initial release — the `humanjs` command line.

`humanjs demo <url>` drives any page the way a person would skim it: land, read the heading, scroll in stages, drift the cursor over a link that is on screen. It is the ten-second answer to "is the motion actually convincing?", with no project to create first. It never clicks, because it runs on your site rather than ours.

`humanjs run <script>` executes a HumanJS flow with the browser and the `Human` instance already wired, so the script is only the flow. `.ts` files run directly with no build step.

Both accept `--record <file>`, which dispatches on the extension — `.mp4`, `.webm`, `.gif`, `.json`, `.spec.ts` for a committable Playwright test, or `.ts` for a flow that `humanjs run` takes as it is, in any folder and with nothing installed — plus `--personality`, `--speed`, `--seed`, `--timeout`, `--viewport` and `--headless`. Every flag does the same with and without `--record`, and `example.com` and `localhost:3000` work wherever a URL does.

A command that was typed wrong exits with code 2, before a browser opens: a flag the command does nothing with, a value on an on/off flag (`--headless=false`), something that is not a URL, an output that cannot be written or that would replace the file the command reads. Code 1 means that it ran and failed.

With `--my-browser`, `demo`, `compare`, `run` and `replay` work in a window of the browser you have open instead, signed in to everything you are: `humanjs demo https://your-app.com --my-browser`. **The command acts with your accounts there**, so your browser asks for your permission first, and HumanJS says what to do. Your tabs are left alone, and the window is closed at the end, also after Ctrl-C. It needs Chrome 144 or a browser made from it. With several open, name one: `--my-browser=chrome`.

npm cannot ship a browser, so on a machine that has never run Playwright the first command says in one line that it is fetching Chromium, downloads the build its Playwright expects, and carries on. `HUMANJS_AUTO_INSTALL=false` turns the download off and prints the install command instead, as in `@humanjs/mcp`.

What a machine, an address or a site gets wrong is reported in a sentence that ends in what to do, not in a stack trace: no display (CI, containers, SSH) prints the same command with `--headless`, a bare Linux image prints the `install-deps` command, a missing ffmpeg says how to get one, and a page that does not open says which one and why. A page that opens and is the site's error page is named as such. Ctrl-C ends any command and leaves no browser, download or temporary file behind.

Note that the unscoped `humanjs` name on npm belongs to an unrelated 2022 package, so the CLI is reached as `npx @humanjs/cli`. Installed globally, the binary is plain `humanjs`.
