# @humanjs/cli

<p>
  <a href="https://www.npmjs.com/package/@humanjs/cli"><img alt="npm" src="https://img.shields.io/npm/v/@humanjs/cli"></a>
  <a href="https://www.npmjs.com/package/@humanjs/cli"><img alt="downloads" src="https://img.shields.io/npm/dt/@humanjs/cli"></a>
  <a href="https://github.com/totigm/humanjs"><img alt="GitHub" src="https://img.shields.io/badge/GitHub-totigm%2Fhumanjs-181717?logo=github"></a>
  <a href="https://github.com/totigm/humanjs/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/totigm/humanjs/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/totigm/humanjs/blob/main/LICENSE"><img alt="license" src="https://img.shields.io/npm/l/@humanjs/cli"></a>
  <a href="https://humanjs.dev"><img alt="website" src="https://img.shields.io/badge/website-humanjs.dev-emerald"></a>
</p>

Command line for [HumanJS](https://humanjs.dev). Watch humanized browser automation on any page, compare it against plain Playwright, check the accessibility and theming paths, run HumanJS scripts, and replay a recorded session as a regression check — without creating a project.

```bash
npx @humanjs/cli demo https://example.com
```

A browser opens, lands on the page, reads the heading, scrolls in stages, and drifts the cursor over a link — the way a person skims. That is the whole pitch, in one command, before you write a line of code.

**The first run downloads Chromium.** npm cannot ship a browser, so on a machine that has never run Playwright the CLI says so in one line, fetches the build it needs (a few hundred MB, once), and carries on. Set `HUMANJS_AUTO_INSTALL=false` to have it stop and print the install command instead.

Two machines it cannot fix for you, and says so instead of printing a stack trace:

- **No display** (CI, a container, an SSH session). A window cannot open, so it prints the same command with `--headless` — and, for `demo`, with `--record tour.gif`, since a headless tour that records nothing shows nothing. It does not switch to headless on its own: a run that reports success after showing nothing would be worse than the error.
- **Missing system libraries** (a bare Linux image). Chromium is on disk but cannot start; it prints the `install-deps` command that fixes it.

> **On the command name.** The unscoped `humanjs` name on npm belongs to an unrelated package from 2022, so `npx humanjs` does **not** reach this CLI. Use `npx @humanjs/cli`. Installed (`npm i -g @humanjs/cli`), the binary is plain `humanjs`.

## Commands

Where a command takes a URL, `example.com` and `localhost:3000` work as typed: a missing scheme is `https`, or `http` for your own machine.

### `demo <url>`

Drives any page the way a person would skim it.

```bash
npx @humanjs/cli demo https://your-site.com
npx @humanjs/cli demo https://your-site.com --record tour.gif
```

Every step is optional at runtime: a page with no heading, nothing to scroll, or no links simply gets fewer steps rather than an error. **It never clicks** — it runs on your site, not ours, so it will not navigate away, submit a form, or fire a side effect.

### `compare <url>`

Records the same tour twice — once as straight Playwright, once humanized — and stacks them side by side into one video.

```bash
npx @humanjs/cli compare https://example.com --record before-after.mp4
```

```
recording the Playwright lane (speed: instant)…
recording the HumanJS lane (careful)…
combining…

  before-after.mp4
  Playwright 2.2s · HumanJS 13.3s (6.2× longer, and that is the point)
```

The robotic lane is not a caricature: it is `speed: 'instant'`, the documented mode that bypasses humanization and runs as plain Playwright. Both lanes execute the identical tour, so the only variable on screen is the motion.

The lanes rarely last the same time, and that asymmetry is the message — the robotic side finishes early and **holds on its final frame** while the other is still moving. Writes `humanjs-compare.mp4` unless you pass `--record`, which takes an `.mp4`, a `.webm` or a `.gif`. A GIF is made to be embedded: at most 1200 pixels wide, 15 frames a second. Each lane has a pace of its own, so it does not take `--speed`.

### `check <url>`

Renders the page under each accessibility and theming condition a real machine can be in, writes a screenshot of each, and reports which ones the page actually responds to.

```bash
npx @humanjs/cli check https://example.com
```

```
checked https://example.com at 1280×800

  baseline       humanjs-check/baseline.png
  dark           humanjs-check/dark.png
                 renders differently from baseline
  forced-colors  humanjs-check/forced-colors.png
                 renders differently from baseline
  reduced-motion humanjs-check/reduced-motion.png
                 a still cannot show this — record under it instead:
                 humanjs demo <url> --reduced-motion --record motion.mp4
```

Four screenshots on their own are four screenshots you have to compare by eye. The comparison is the point: **a condition reported as identical to baseline is a page that very likely has no branch for it**, which is a finding you can act on.

The baseline is light with no accessibility preference set — what a fresh browser reports — whatever your own machine is set to. Each condition changes one thing from there.

Animation does not count as a difference. Each screenshot is taken with time held still: CSS animations and transitions finished, timers and `requestAnimationFrame` on a paused clock, the text caret hidden. Whatever still changes from one load to the next (a video, a background drawn at random) is found by loading the baseline again, and left out of the comparison. The report says how much of the page that is, and calls a condition identical only when all of the page was compared.

An error page is not the page you asked about. When the site answers with one, the report says so and the command exits 1.

Reduced motion is the honest exception, and the command says so rather than implying a verdict it cannot support. The difference there is in movement, not layout, so proving it needs a recording — see below.

Writes to `humanjs-check/` unless you pass `--out <dir>`. With [several sizes](#checking-several-sizes-at-once), each one gets a folder of its own in there.

### `replay <timeline.json>`

Re-runs a recorded session and reports whether it still works.

```bash
npx @humanjs/cli demo https://example.com --record flow.json   # capture
npx @humanjs/cli replay flow.json --headless --timeout 3000   # verify
```

```
replaying flow.json — 6 steps (careful, human)

  ✓  1  goto
  ✓  2  sleep
  ✓  3  read
  ✓  4  sleep
  ✗  5  hover
        locator.waitFor: Timeout 3000ms exceeded.

  FAIL  step 5 of 6 (hover) · 13.6s
```

**It exits 1 on the first failed step**, which is the whole point — it drops into a CI job with no test framework and no code. A clean run exits 0. A step that opens a page fails when the site answers with an error page (404, 500): the page is there, and it is not the one that was recorded.

**A step it did not perform is not a pass.** A masked password, a read recorded as a word count, or a step that had already failed while recording has nothing to replay. It is printed as skipped, with the reason, and counted apart; a run where nothing at all was performed fails:

```
  –  4  type  skipped: the text was not recorded (a password, or captureInputs was off)

  PASS  11 of 12 steps, 1 skipped · 9.4s
```

To replay a masked input, add `"secret": "APP_PASSWORD"` to that step's `params`, set the variable, and allow it with `--secret APP_PASSWORD`. A timeline reads only the variables you name: one that asks for another stops before the browser opens. The step fails if the variable is not set.

**Uploads need `--upload-dir <dir>`.** A recording keeps the path your script used, and a timeline should not get to pick files from whatever machine replays it. Each file is looked up by its name in that folder, and only there. Without the flag, a timeline with uploads stops before the browser opens.

A file that is not a timeline, was written by a newer version, or has a misspelled action or a missing param is rejected before the browser opens too (exit code 2). Even so, a timeline drives a browser on your machine: read one from someone else before you run it.

The personality, speed, seed and page size the timeline was recorded with are reused unless you override them (in [your own browser](#your-own-browser), the page has the size of the window). A run captured as `distracted` replays differently under `careful`, so reproducing the original conditions is the only sane default for a regression check.

`--record` works here too, so a replay can produce the video: `replay flow.json --record regression.mp4`.

### `run <script>`

Runs a HumanJS flow with the browser and the `Human` instance already wired. The script is only the flow:

```ts
// flow.ts
export default async (human) => {
  await human.goto('https://example.com');
  await human.type('#email', 'you@company.com');
  await human.click('text=Sign in');
};
```

```bash
npx @humanjs/cli run flow.ts
npx @humanjs/cli run flow.ts --record login.spec.ts --headless
```

`.ts` files run directly — no build step, no tsconfig. A named `run` export works as well as the default one. The flow receives `(human, page)`, so the raw Playwright `Page` is there when you need it.

`--record flow.ts` writes a flow of this same form, from any command, so a tour or a replay can be turned into a script to edit and run:

```bash
npx @humanjs/cli demo https://example.com --record tour.ts
npx @humanjs/cli run tour.ts
```

The scripts that `recording.toHumanJS()` writes in the library are programs that open their own browser. Run those with `npx tsx`, or export them with `{ flow: true }`.

## Options

A command refuses a flag it does nothing with, rather than ignoring it. `demo`, `run` and `replay` take all of these but `--out`; `compare` takes the same without `--speed`; `check` takes `--viewport`, `--timeout`, `--out`, `--headed` and `--headless`.

| Option                   | Purpose                                                                                                                                                        |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--record <file>`        | Also record the session. The extension picks the format: `.mp4` `.webm` `.gif` `.json` (timeline) `.ts` (HumanJS flow, for `run`) `.spec.ts` (Playwright test) |
| `--personality <name>`   | `careful` · `fast` · `distracted` · `precise` (default `careful`)                                                                                              |
| `--speed <pace>`         | `human` · `fast` · `instant` (default `human`)                                                                                                                 |
| `--seed <string>`        | Deterministic run — same seed, same trajectory, every time                                                                                                     |
| `--viewport <WxH>`       | Browser size (default `1280x800`; `1440×900` works too). Accepts a comma-separated list to sweep sizes — see below                                             |
| `--my-browser[=<name>]`  | Work in a window of the browser you have open, with your logins. **The command acts with your accounts.** See [Your own browser](#your-own-browser)             |
| `--reduced-motion`       | Render under `prefers-reduced-motion: reduce` — pair with `--record`, since a still cannot show motion                                                         |
| `--color-scheme <c>`     | `light` or `dark`                                                                                                                                              |
| `--forced-colors`        | Render under `forced-colors: active` (Windows High Contrast)                                                                                                   |
| `--out <dir>`            | Where `check` writes its screenshots (default `humanjs-check`)                                                                                                 |
| `--upload-dir <dir>`     | The only folder `replay` attaches files from. Required when the timeline has uploads                                                                           |
| `--timeout <ms>`         | Per-action timeout. Playwright's default is 30000, which makes a failing CI step wait half a minute to report something it knew immediately                    |
| `--headed`, `--headless` | With a window, or without one. The default is headed, because the point of `demo` is watching it                                                               |
| `-h`, `--help`           | Usage                                                                                                                                                          |
| `-v`, `--version`        | Version                                                                                                                                                        |

## Testing the reduced-motion path

`demo`, `compare`, `run` and `replay` take `--reduced-motion`, `--color-scheme <light|dark>` and `--forced-colors`, applied before the first navigation so a page that reads the preference once at boot still sees it.

`--reduced-motion` is the one worth calling out. It is normally impossible to exercise without changing an OS setting, so the reduced-motion branch tends to ship unverified — and it fails quietly, because the people who depend on it are the least likely to report it. Pair it with `--record` and you get a video of the path actually running:

```bash
npx @humanjs/cli demo https://example.com --reduced-motion --record motion.mp4
```

That is the check a screenshot cannot make.

## Checking several sizes at once

`--viewport` takes a list, and the command runs once per size, with the size in the name of everything it writes:

```bash
npx @humanjs/cli demo https://example.com --viewport 1440x900,390x844 --record tour.gif
# → tour-1440x900.gif
# → tour-390x844.gif

npx @humanjs/cli check https://example.com --viewport 1440x900,390x844
# → humanjs-check/1440x900/dark.png …
# → humanjs-check/390x844/dark.png …
```

It applies to every command, so a responsive regression check is one invocation rather than two that someone has to remember to keep in sync:

```bash
npx @humanjs/cli replay flow.json --viewport 1440x900,390x844 --headless
```

A single size behaves exactly as before — no banner, and the output keeps the filename you asked for.

## Your own browser

With `--my-browser`, a command works in a window of the browser you have open, with your logins and your extensions, and downloads no Chromium:

```bash
npx @humanjs/cli demo https://your-app.com --my-browser
```

```
Google Chrome is open, but it is not accepting connections yet.
In Google Chrome, open  chrome://inspect/#remote-debugging  and tick the checkbox.
Google Chrome is asking for permission: choose Allow.
✓ Connected to Google Chrome
```

You tick the checkbox once. Your browser asks for permission every time a command connects, and once per command: `compare` opens its two windows with the same permission. [The library's README](https://github.com/totigm/humanjs/blob/main/packages/playwright/README.md#use-the-browser-you-already-have-open) has the details, and the browsers it looks for.

> **The command acts with your accounts there.** A flow or a timeline can do whatever you can do on the sites you are signed in to, so read one from someone else before you run it. The permission your browser gives is for the whole profile, not for one site.

It needs Chrome 144 or later, or a browser made from it. **So far it has only been tried with a test copy of Chromium.** The others should work, because they are made from the same browser. Firefox and Safari do not offer this connection. If several browsers are open, say which one: `--my-browser=chrome`, with the equals sign.

What to expect:

- **Your tabs are left alone.** The command has a window of its own. It does not read, change or close your tabs, and does not move your mouse.
- **It closes its window at the end**, also when it fails and when you press Ctrl-C, which can take up to two seconds here. Your browser stays open. The window stays, for you to close, if your browser hangs, if the command is killed with `kill -9`, or if a flow calls `process.exit()`.
- **A tab that a flow opens from a link with Cmd, Ctrl or Shift, or with a middle click, counts as yours**, for example with `human.press('Mod+Enter')`. Your browser does not say who opened it. So the flow does not see that tab, and it stays open, together with the window it is in.
- **If you pause the command with Ctrl-Z**, a link of yours that opens in a new tab waits until the command goes on or ends.
- **You can close that window, or quit the browser, at any time.** The command stops there, says so, exits with code 1 and writes no recording. Only `run` can take longer to notice a closed window: a flow may close its page on purpose and go on, so it stops the next time the flow does something in the page, and ends as usual if it does nothing more there.
- **The page has the size of the window.** `--viewport` does not go with it, and `replay` does not use the size the timeline was recorded at. In a flow, `page.viewportSize()` is `null`. If you resize one of the windows of `compare`, the shorter side of the video is black at the bottom.
- **`--reduced-motion`, `--color-scheme` and `--forced-colors` apply to its window only**, from the first page on. A tab that a page opens gets them a moment after it starts to load, so a script that reads a preference only once can miss it.

`check` does not take the flag: it opens the page in a clean profile for every condition, so it needs a browser of its own.

## Record once, verify forever

`--record` and `replay` are two halves of one loop. Record a flow to `.json`, and every later run of `replay` checks that it still works — no test framework, no code, and a non-zero exit when it breaks:

```bash
npx @humanjs/cli run checkout.ts --record checkout.json --headless
# ...later, in CI
npx @humanjs/cli replay checkout.json --headless --timeout 5000
```

The `.spec.ts` export below is the other route: it hands you a `@playwright/test` file if you would rather own the test. `replay` is the route that needs nothing else installed.

## Recording a flow as a test

`--record` dispatches on the extension, so the same run can produce a video for a README or a committable test:

```bash
npx @humanjs/cli run checkout.ts --record checkout.spec.ts --headless
```

That writes a `@playwright/test` spec with assertions derived from the run. Typed text is captured so the test is runnable — **except password fields, which are always masked**. That is deliberate: read the value from an env var in the generated file rather than pasting the secret back in.

## Exit codes

| Code         | Meaning                                                                                                                                                                           |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`          | It ran. For `replay`, every step passed                                                                                                                                           |
| `1`          | It ran and failed: a step of a `replay`, an action in a `run`, a page that did not load, a `check` or a `replay` that got an error page, a machine that needs something installed |
| `2`          | The command was typed wrong, and nothing was run                                                                                                                                  |
| `130`, `143` | It was interrupted, by Ctrl-C or by `kill`. Nothing is left behind                                                                                                                |

## Honest limits

- Built on Playwright — humanizes it, does not replace it. Will not defeat sophisticated bot detection, and is not meant to.
- `demo` runs against pages it has never seen. It is defensive by design, so on an unusual layout it does less rather than failing.
- Recording video or GIF needs `ffmpeg`, which comes with it as `ffmpeg-static`. If its install script did not run, install an `ffmpeg` from your system or set `FFMPEG_PATH`; without any, the command says so before it opens a browser. `.json` timelines and code exports have no such dependency.
- `compare` runs the tour twice and then encodes, so it takes roughly twice as long as `demo` plus the stack.

## License

MIT
