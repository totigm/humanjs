# @humanjs/cli

## 0.1.0

### Minor Changes

- a38cf74: Add `humanjs compare <url>` — the side-by-side, generated for your own site.
  
  Records the same tour twice, once as straight Playwright and once humanized, and stacks them horizontally into one video:
  
  ```bash
  npx @humanjs/cli compare https://your-app.com --record before-after.mp4
  ```
  
  The robotic lane is not a caricature of bad automation — it is `speed: 'instant'`, the documented mode that bypasses humanization entirely. Both lanes run the identical tour and end it on the same link, so the only variable on screen is the motion, and no timing math is reimplemented to fake the comparison. If something has covered that link by the second lane, a cookie banner for one, the lane ends without the hover after two seconds and the video is still made.
  
  The lanes rarely last the same time, which is the message rather than a problem: the shorter one is extended by holding its final frame, so the robotic side sits frozen while the other is still working. The summary names the ratio.
  
  `--record` takes an `.mp4`, a `.webm` or a `.gif` made to be embedded: a palette of its own, 15 frames a second and at most 1200 pixels of width. The file appears when it is complete, so a run that is interrupted leaves the previous one.
  
  Lane labels are painted by the browser rather than burned in with ffmpeg's `drawtext`, which needs a font file present on the host and fails differently on every machine. They work under a strict Content Security Policy, and the page's own policy stays in force, so what is compared is what its visitors get.
- 434933d: Initial release — the `humanjs` command line.
  
  `humanjs demo <url>` drives any page the way a person would skim it: land, read the heading, scroll in stages, drift the cursor over a link that is on screen. It is the ten-second answer to "is the motion actually convincing?", with no project to create first. It never clicks, because it runs on your site rather than ours.
  
  `humanjs run <script>` executes a HumanJS flow with the browser and the `Human` instance already wired, so the script is only the flow. `.ts` files run directly with no build step.
  
  Both accept `--record <file>`, which dispatches on the extension — `.mp4`, `.webm`, `.gif`, `.json`, `.spec.ts` for a committable Playwright test, or `.ts` for a flow that `humanjs run` takes as it is, in any folder and with nothing installed — plus `--personality`, `--speed`, `--seed`, `--timeout`, `--viewport` and `--headless`. Every flag does the same with and without `--record`, and `example.com` and `localhost:3000` work wherever a URL does.
  
  A command that was typed wrong exits with code 2, before a browser opens: a flag the command does nothing with, a value on an on/off flag (`--headless=false`), something that is not a URL, an output that cannot be written or that would replace the file the command reads. Code 1 means that it ran and failed.
  
  npm cannot ship a browser, so on a machine that has never run Playwright the first command says in one line that it is fetching Chromium, downloads the build its Playwright expects, and carries on. `HUMANJS_AUTO_INSTALL=false` turns the download off and prints the install command instead, as in `@humanjs/mcp`.
  
  What a machine, an address or a site gets wrong is reported in a sentence that ends in what to do, not in a stack trace: no display (CI, containers, SSH) prints the same command with `--headless`, a bare Linux image prints the `install-deps` command, a missing ffmpeg says how to get one, and a page that does not open says which one and why. A page that opens and is the site's error page is named as such. Ctrl-C ends any command at once and leaves no browser, download or temporary file behind.
  
  Note that the unscoped `humanjs` name on npm belongs to an unrelated 2022 package, so the CLI is reached as `npx @humanjs/cli`. Installed globally, the binary is plain `humanjs`.
- 94aaaaf: Add media emulation flags to every command, and a `check` command that reports which ones a page responds to.
  
  `--reduced-motion`, `--color-scheme <light|dark>` and `--forced-colors` are applied before the first navigation, so a page that reads the preference once at boot still sees it. Reduced motion is the one that matters: it cannot normally be exercised without changing an OS setting, so that branch ships unverified — and it fails quietly, since the people who depend on it are the least likely to report it. Paired with `--record`, the path can finally be watched:
  
  ```bash
  humanjs demo https://your-app.com --reduced-motion --record motion.mp4
  ```
  
  `humanjs check <url>` renders the page under dark, forced-colors and reduced-motion, writes a full-page screenshot of each, and compares them with a baseline: light, with no accessibility preference, whatever the machine is set to. Four screenshots alone are four screenshots someone has to eyeball; the comparison is the value — a condition that renders the same as the baseline is a page that very likely has no branch for it.
  
  Pages that move on their own can be checked too. Time is held still for every screenshot (CSS animations finished, timers and `requestAnimationFrame` on a paused clock, caret hidden), and each condition is a first visit. What still changes from one load to the next, such as a video, is found by loading the baseline again and left out: the report says how much of the page that is, and calls a condition identical only when all of the page was compared.
  
  Reduced motion is excluded from that verdict on purpose. The difference there is in movement, not layout, so a still frame cannot settle it either way; the command says so and points at the recording route instead of implying a conclusion it cannot support.
  
  When the site answers with an error page, the report says so and the command exits 1.
- 1598660: Add `humanjs replay <timeline.json>`.
  
  `replayTimeline` has returned per-step pass/fail since the recorder shipped, but nothing outside the library could reach it. `replay` exposes it and **exits 1 on the first failed step**, naming the step that broke — so a recorded `.json` becomes a regression check that drops into CI with no test framework and no code:
  
  ```bash
  humanjs demo https://app.example --record flow.json
  humanjs replay flow.json --headless
  ```
  
  The personality, speed and seed the timeline was captured with are reused unless overridden. A run recorded as `distracted` replays differently under `careful`.
  
  A step that opens a page fails when the site answers with an error page, which a browser on its own takes for any other page.
  
  A step is not marked as passed unless it was performed. Steps with nothing to replay, such as a masked password, are printed as skipped with the reason and counted apart in the summary: `PASS  11 of 12 steps, 1 skipped`. A run in which nothing was performed fails.
  
  A timeline with uploads needs `--upload-dir <dir>`. Files are looked up by name in that folder and nowhere else, and the command stops before opening a browser when the flag or a file is missing. Files that are not timelines, come from a newer version, or have an unknown action or a missing param are rejected at the same point.
  
  A step marked with `"secret": "APP_PASSWORD"` types what that environment variable holds, once you allow it with `--secret APP_PASSWORD`. A timeline that asks for a variable you did not name stops before the browser opens.
  
  The page has the size the timeline was recorded at, unless you pass `--viewport`.
  
  `--timeout <ms>` applies to every step. Playwright's 30s default makes a failing step take 32 seconds to report something it knew in two.
- 7145c1c: `--viewport` accepts a list.
  
  Passing `--viewport 1440x900,390x844` runs the command once per size, so checking a desktop and a phone layout is one invocation rather than two that have to be kept in sync by hand. It applies to every command, `replay` included, which makes a responsive regression check a single line in CI.
  
  Everything a command writes carries its size: `tour-390x844.gif`, `flow-390x844.spec.ts`, `humanjs-compare-390x844.mp4`, and for `check` a folder per size (`humanjs-check/390x844/dark.png`). A single viewport writes the exact filename requested, with no suffix and no banner.
- f765bcf: Node 22 or newer is required.
  
  The packages used to claim Node 20, which reached the end of its life in April 2026 and which nothing here was tested on. Node 22 is what the tests run on.

### Patch Changes

- 40f0c28: Built with tsdown instead of tsup, which is no longer maintained. Same files, same exports and same types. `@humanjs/playwright/test` now imports the main entry instead of sharing an internal chunk with it.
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
