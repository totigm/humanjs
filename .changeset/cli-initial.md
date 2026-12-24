---
"@humanjs/cli": minor
---

Initial release — the `humanjs` command line.

`humanjs demo <url>` drives any page the way a person would skim it: land, read the heading, scroll in stages, drift the cursor over a link. It is the ten-second answer to "is the motion actually convincing?", with no project to create first. It never clicks, because it runs on your site rather than ours.

`humanjs run <script>` executes a HumanJS flow with the browser and the `Human` instance already wired, so the script is only the flow. `.ts` files run directly with no build step.

Both accept `--record <file>`, which dispatches on the extension — `.mp4`, `.webm`, `.gif`, `.json`, `.ts`, or `.spec.ts` for a committable Playwright test — plus `--personality`, `--speed`, `--seed`, `--viewport` and `--headless`.

npm cannot ship a browser, so on a machine that has never run Playwright the first command says in one line that it is fetching Chromium, downloads the build its Playwright expects, and carries on. `HUMANJS_AUTO_INSTALL=false` turns the download off and prints the install command instead, as in `@humanjs/mcp`.

What a machine, an address or a site gets wrong is reported in a sentence that ends in what to do, not in a stack trace: no display (CI, containers, SSH) prints the same command with `--headless`, a bare Linux image prints the `install-deps` command, and a page that does not open says which one and why. Ctrl-C ends any command at once and leaves no browser and no download behind.

Note that the unscoped `humanjs` name on npm belongs to an unrelated 2022 package, so the CLI is reached as `npx @humanjs/cli`. Installed globally, the binary is plain `humanjs`.
