# @humanjs/mcp

<p>
  <a href="https://www.npmjs.com/package/@humanjs/mcp"><img alt="npm" src="https://img.shields.io/npm/v/@humanjs/mcp"></a>
  <a href="https://www.npmjs.com/package/@humanjs/mcp"><img alt="downloads" src="https://img.shields.io/npm/dt/@humanjs/mcp"></a>
  <a href="https://github.com/totigm/humanjs"><img alt="GitHub" src="https://img.shields.io/badge/GitHub-totigm%2Fhumanjs-181717?logo=github"></a>
  <a href="https://github.com/totigm/humanjs/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/totigm/humanjs/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/totigm/humanjs/blob/main/LICENSE"><img alt="license" src="https://img.shields.io/npm/l/@humanjs/mcp"></a>
  <a href="https://humanjs.dev"><img alt="website" src="https://img.shields.io/badge/website-humanjs.dev-emerald"></a>
</p>

Model Context Protocol server for [HumanJS](https://humanjs.dev) — let AI agents drive a Playwright browser with **humanized** motion, typing, and reading dwell.

It's Playwright-MCP-but-humanized: the same stdio protocol every desktop AI client speaks, except every action moves like a person and the cursor is visible — so live demos and recordings look real, not robotic.

> **Audience:** AI agent builders, QA engineers, and demo/tutorial creators. HumanJS is **not** a scraping, captcha-bypass, or "undetectable automation" tool — see the [non-goals](https://humanjs.dev).

## Quick start

Add it to your MCP client config. The server runs over stdio via `npx`, so there's nothing to install globally.

**Claude Desktop** (`claude_desktop_config.json`), **Claude Code** (`~/.claude.json` or project `.mcp.json`), **Cursor** (`.cursor/mcp.json`), **Codex**, **Cline**, etc. all use the same shape:

```jsonc
{
  "mcpServers": {
    "humanjs": {
      "command": "npx",
      "args": ["-y", "@humanjs/mcp"],
      "env": { "HUMANJS_PERSONALITY": "careful" }
    }
  }
}
```

Restart the client, then ask it to do something in a browser:

> "Use HumanJS to open example.com, search for 'docs', and screenshot the result."

The first browser action launches a visible Chromium window with the humanized cursor overlay.

> **Requirements:** Node ≥ 22. The `playwright` npm package is bundled as a dependency, and the **Chromium browser binary downloads automatically** on first launch if it's missing (~150MB, one time). To disable that auto-download in locked-down environments, set `HUMANJS_AUTO_INSTALL=false` and install manually with `npx playwright install chromium`.

### One-command install

Some clients can register the server for you, no manual JSON:

**Claude Code:**

```bash
# this project only (default scope: local)
claude mcp add humanjs --env HUMANJS_PERSONALITY=careful -- npx -y @humanjs/mcp

# all your projects (global): add --scope user (-s user)
claude mcp add humanjs --scope user --env HUMANJS_PERSONALITY=careful -- npx -y @humanjs/mcp
```

`--scope` is `local` (default, this project only), `user` (you, across all projects), or `project` (shared via a checked-in `.mcp.json`). Use `user` for a one-time global install.

**Cursor** — one click:

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/install-mcp?name=humanjs&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBodW1hbmpzL21jcCJdfQ==)

The `config` payload is base64 of `{"command":"npx","args":["-y","@humanjs/mcp"]}` — regenerate it via [cursor.com/docs/mcp/install-links](https://cursor.com/docs/mcp/install-links) if you change the command or add env vars.

## Environment variables

| Variable | Values | Default | Purpose |
|---|---|---|---|
| `HUMANJS_PERSONALITY` | `careful` \| `fast` \| `distracted` \| `precise` | `careful` | Default personality for every session. |
| `HUMANJS_SPEED` | `human` \| `fast` \| `instant` | `human` | Humanization pace. `human` = full realistic motion; `fast` = humanized but quick; `instant` = no humanized motion. Changes how long each action *executes*, not the wait between actions. |
| `HUMANJS_HEADLESS` | `true` \| `false` | `false` | Headless browser. Default is visible — the point of the MCP. |
| `HUMANJS_OUTPUT_DIR` | path | server's CWD | Where screenshots and recordings are written. |
| `HUMANJS_UPLOAD_DIR` | path | — | Folder `human_upload` reads files from. Uploads are off until you set it: point it at a folder that holds only files meant for uploading. |
| `HUMANJS_ALLOW_FILE_URLS` | `true` \| `false` | `false` | Let `human_goto` open `file:` URLs, e.g. local HTML fixtures. The agent can read whatever it opens, so this lets it read the disk. |
| `HUMANJS_VIEWPORT` | `WIDTHxHEIGHT` | `1440x900` | Default viewport for new sessions. Bump to `1920x1080` for crisper recordings. Does not apply in your own browser. |
| `HUMANJS_ACTION_TIMEOUT` | milliseconds | `5000` | How long a click, hover, type… waits for its target to be actionable before failing. Short on purpose: a covered or disabled target fails fast with an error naming the cause, which an agent can act on. Navigation keeps a 30s minimum. `0` waits forever. |
| `HUMANJS_AUTO_INSTALL` | `true` \| `false` | `true` | Auto-download the Chromium binary on first launch if missing. Set `false` to require a manual `npx playwright install chromium`. |
| `HUMANJS_PERSIST` | `true` \| `false` | `false` | Persist a profile across runs (logins/cookies survive). Uses `~/.humanjs/profile` unless `HUMANJS_USER_DATA_DIR` is set. See [Browser modes](#browser-modes). |
| `HUMANJS_USER_DATA_DIR` | path | — | Explicit persistent profile directory (implies persistence). |
| `HUMANJS_MY_BROWSER` | `true` \| `false` \| a [browser name](#your-own-browser) | `false` | Work in a window of the browser you have open, with your logins. **The agent acts with your accounts.** See [Your own browser](#your-own-browser). |
| `HUMANJS_CDP_URL` | URL | — | Work in a window of a browser you started with a debugging port (e.g. `http://localhost:9222`), with its logins. |
| `HUMANJS_CHANNEL` | `chrome` \| `msedge` \| … | bundled Chromium | Launch an installed browser's binary instead of bundled Chromium. Does **not** by itself reuse your profile/logins. |

All of these go in the `env` block of the client config from [Quick start](#quick-start) — for example, a bigger default viewport and headless mode:

```jsonc
{
  "mcpServers": {
    "humanjs": {
      "command": "npx",
      "args": ["-y", "@humanjs/mcp"],
      "env": {
        "HUMANJS_PERSONALITY": "careful",
        "HUMANJS_VIEWPORT": "1920x1080",
        "HUMANJS_HEADLESS": "false"
      }
    }
  }
}
```

Changes to `env` take effect on the next client restart. To resize without restarting, use the `human_set_viewport` tool mid-session.

## Tools

**Primitives** — the humanized actions:

| Tool | What it does |
|---|---|
| `human_goto` | Navigate to a URL |
| `human_click` | Click (selector **or** x/y coordinates) |
| `human_rightClick` | Context-menu click (selector or coordinates) |
| `human_doubleClick` | Double-click (selector or coordinates) |
| `human_hover` | Hover an element (tooltips, dropdowns) |
| `human_move` | Move the cursor (selector or coordinates) |
| `human_drag` | Drag between two points (each a selector or coordinates) |
| `human_type` | Type with realistic per-key rhythm |
| `human_paste` | Insert text in one shot (Cmd-V semantic) |
| `human_clear` | Empty a field (select all, delete), e.g. to replace its value |
| `human_selectText` | Highlight an element's text, or a part of it |
| `human_check` | Tick a checkbox or radio, if it isn't already |
| `human_uncheck` | Untick a checkbox, if it is ticked |
| `human_selectOption` | Choose from a native `<select>`, by value |
| `human_upload` | Attach files from `HUMANJS_UPLOAD_DIR` to a file input |
| `human_press` | Press a key or chord (`Enter`, `Mod+S`, …) |
| `human_scroll` | Scroll the page or a container; `block` says where a target element ends up |
| `human_read` | Dwell as if reading (visible cursor scan) |

Click / rightClick / doubleClick / move / drag take a **selector or raw x/y coordinates** — coordinates are the fallback for controls with no clean selector (icon-only buttons, canvas, SVG) that the agent can see in a screenshot.

If the page opens a new tab, the answer says so, with its address. The session stays on the original tab.

**Navigation** — the browser's own buttons, and waiting for the page:

| Tool | What it does |
|---|---|
| `human_page_info` | The page's URL and title |
| `human_reload` | Reload the page |
| `human_goBack` | Back in the tab's history |
| `human_goForward` | Forward in the tab's history |
| `human_waitForURL` | Wait until the page is at a URL, or one that matches a pattern (`**/dashboard`) |
| `human_waitForLoadState` | Wait for `load`, `domcontentloaded` or `networkidle` |

**Inspection** — read page state so the agent isn't flying blind:

| Tool | What it does |
|---|---|
| `human_screenshot` | Capture the page/element; returns the image to view, optionally saves it. `format: "jpeg"` is much smaller; `inline: false` with a `filename` only saves |
| `human_page_text` | Visible text of the whole page |
| `human_outline` | Accessibility-tree outline — every interactive element by role + name |
| `human_get_text` | Visible text of one element, or of every match with `all` |
| `human_get_attribute` | An element's attribute (`aria-label`, `href`, …), or every match's with `all` |
| `human_get_html` | An element's `outerHTML` — discover the real selector of a control |

`human_get_text`, `human_get_attribute` and `human_get_html` read the first match by default. Pass `all: true` to sweep every match instead — every image `src`, every row label, every link `href` — with `limit` capping how many come back. A sweep survives a page that changes underneath it: an element replaced mid-read is marked in place and counted in the footer, so you get the rest of the values instead of one error. Prefer `human_get_attribute` with `all` over `human_get_html` when you only need one attribute per element: same answer, a fraction of the tokens.

Text from a page comes back marked as such, with the page's address, and at most 20,000 characters at a time. An answer that was cut says which `offset` continues:

```
<page-content id="9f2c11ab" url="https://example.com/terms">
…
</page-content id="9f2c11ab">
— characters 0 to 20000 of 84211; pass offset: 20000 for more
```

**Observability** — what the page said about itself:

| Tool | What it does |
|---|---|
| `human_console_messages` | Console output and uncaught page errors, filterable by regex or `onlyErrors` |
| `human_network_requests` | Responses with method/URL/status/timing; `onlyFailures` covers 4xx/5xx *and* requests that never completed |

Both start capturing when the session opens, so you can act first and ask afterwards — there is no "start capturing" call to forget. These are the only way to see a CORS rejection, a 404 on an asset, or a thrown `TypeError`: none of them appear in a screenshot or in page text. Buffers hold the last 500 entries and report how many were dropped, so a quiet result is never mistaken for a clean page. Pass `clear: true` to empty a buffer before an action so the next call shows only what that action caused — it discards the whole buffer, not just what came back, and reports how much it threw away. `offset` pages back through older entries.

**Recording** — capture the session:

| Tool | What it does |
|---|---|
| `human_start_recording` | Begin capturing (frames + action timeline) |
| `human_stop_recording` | Finalize and write one or more files — `.mp4` / `.webm` (video), `.gif`, `.json` (timeline), `.ts` (HumanJS script), `.spec.ts` / `.test.ts` (Playwright test). Pass several to export multiple ways, e.g. a video + a ready-to-commit test |

A take is not lost to a bad filename or a failed export. What can be checked beforehand (the names, whether they are taken, whether there are frames for a video) is checked with the recording still running. Then each file is written on its own, and the answer lists what was saved and what failed. If nothing could be saved, the timeline is kept as `.json` and the answer says where.

**Sessions** — only needed for parallel browsers; the default session is implicit:

| Tool | What it does |
|---|---|
| `human_create_session` | Open a new isolated session (optional `personality`, `speed`, `seed`, `width`/`height`) |
| `human_close_session` | Close a session |
| `human_list_sessions` | List open sessions |

Calls on one session run one at a time, in the order they were sent, so an agent can send a whole flow in one turn. `human_close_session` waits for the calls it was sent together with, as the last step of that flow. Sent later, it doesn't wait: it cuts off what is still running, which is how to get rid of an action that is stuck. `human_restart_browser` never waits. Both save a recording that is still open, and so does the server when its client disconnects: the timeline first, then the video.

If you close the browser window, or it crashes, the next call opens a new one and says so in its answer. A session created with `human_create_session` isn't replaced: the answer asks the agent to create it again.

**Config:**

| Tool | What it does |
|---|---|
| `human_set_personality` | Switch preset or blend two presets at runtime |
| `human_set_speed` | Switch humanization pace at runtime (`human` / `fast` / `instant`) |
| `human_set_viewport` | Resize the viewport at runtime (bigger/crisper recording, responsive testing). Not in your own browser |
| `human_emulate_media` | Emulate `prefers-reduced-motion`, `prefers-color-scheme` and `forced-colors` |

`human_emulate_media` is what makes accessibility paths testable. `reducedMotion: 'reduce'` is normally impossible to check without changing OS settings, so a site's reduced-motion path tends to ship unverified; here it is one call. Same for dark mode and Windows High Contrast. Settings persist across navigations until changed — pass `'system'` to stop emulating.

With forced colors emulated, take screenshots of the viewport and scroll between them. From Chromium 159 on, an image larger than the window (`fullPage`, or a tall element) would show the page in its normal colors, so `human_screenshot` fails with an explanation instead of returning it.

**Browser:**

| Tool | What it does |
|---|---|
| `human_browser_info` | Report which browser it works in (fresh, saved profile, or your own), and whether logins persist |
| `human_enable_persistence` | Switch to a persistent profile so logins survive across runs (optionally restart now) |
| `human_restart_browser` | Restart the browser to apply a change, or recover a wedged one |

## Personalities

Four presets, each a different blend of speed, mouse curvature, typo rate, and reading pace:

- `careful` — deliberate, low error rate (default)
- `fast` — quick, minimal dwell
- `distracted` — overshoots, occasional typos and scroll corrections
- `precise` — straight paths, tight aim

Set the default with `HUMANJS_PERSONALITY`, override per session at creation, or change mid-session with `human_set_personality` ("now fill this form like a distracted user").

## Speed

How fast each action *executes* — orthogonal to personality:

- `human` (default) — full realistic pace. Best for polished demo recordings.
- `fast` — same humanized motion (Bezier paths, dwell, typing rhythm) at a brisk pace. A good fit when an agent is getting work done and you still want it to look human.
- `instant` — bypasses humanization entirely (straight Playwright, no visible motion). Maximum throughput when realism doesn't matter.

Set the default with `HUMANJS_SPEED`, override per session at creation (`human_create_session`), or change mid-session with `human_set_speed`.

> **Speed does not change the wait *between* actions.** That gap is the MCP client running one model inference per tool call — inherent to agentic tool use and outside this server's control. Speed only affects how long an action takes to run once it starts. To reduce between-action waiting, make fewer tool calls.

## Browser modes

By default each run gets a **fresh, empty browser** — predictable and isolated, but with no saved logins. Ways to change that:

| You want… | Set | What you get |
|---|---|---|
| Work with the logins you already have | `HUMANJS_MY_BROWSER=true` | A window in the browser you have open, signed in to everything you are. The agent acts with your accounts. See [Your own browser](#your-own-browser). |
| Stay logged in across runs, apart from your own browser | `HUMANJS_PERSIST=true` (or `HUMANJS_USER_DATA_DIR=/path`) | A dedicated HumanJS profile. Sign in once *in it*; it persists. Starts empty. |
| Work in a browser you started by hand | `HUMANJS_CDP_URL=http://localhost:9222` | A window in a browser you started with `--remote-debugging-port`. See [A browser you start by hand](#a-browser-you-start-by-hand). |
| A specific browser binary | `HUMANJS_CHANNEL=chrome` | Launches installed Chrome instead of bundled Chromium. **On its own, still a fresh profile.** |

If several are set, the order is `HUMANJS_CDP_URL`, `HUMANJS_MY_BROWSER`, a saved profile.

Common trap: `HUMANJS_CHANNEL=chrome` alone does **not** give you your existing Chrome cookies/logins — it only swaps the binary. To have logins, use your own browser or a saved profile.

You can also turn on a saved profile from chat: `human_enable_persistence` (then `human_restart_browser` to apply now), and `human_browser_info` reports the mode of the browser that is running, plus any change waiting for a restart. It takes an optional profile **name**, to keep separate logins apart, stored under `~/.humanjs/profiles/`. A specific folder is `HUMANJS_USER_DATA_DIR`. That one and your own browser are settings that only you can turn on: reaching a browser you already use is your decision, and there is no tool for it.

Only a fresh browser has named, parallel sessions (`human_create_session`). In the other modes there is one session.

### Your own browser

```jsonc
{
  "mcpServers": {
    "humanjs": {
      "command": "npx",
      "args": ["-y", "@humanjs/mcp"],
      "env": { "HUMANJS_MY_BROWSER": "true" }
    }
  }
}
```

The agent gets a window of its own in the browser you have open, next to yours, and you go on using yours.

> **The agent acts with your accounts there.** Whatever you are signed in to, it can read and use: your mail, your shop, your admin panel. And the permission your browser gives is for the whole profile, not for one site. Turn this on for tasks that need your logins, watch what it does, and be wary of pages that try to manipulate an agent. See [Security](#security).

What you do:

1. **Once:** open `chrome://inspect/#remote-debugging` in your browser and tick the checkbox that lets programs connect to it. It stays ticked until you untick it.
2. **Every time the server connects:** your browser asks for permission. Choose Allow. The server connects on its first action and keeps that connection, so this is once each time your client starts it, and again after `human_restart_browser` or after you quit the browser.

If either is missing, the agent is told, and passes it on to you:

```
Google Chrome is open, but it is not accepting connections yet.
In Google Chrome, open  chrome://inspect/#remote-debugging  and tick the checkbox.
```

An action waits 20 seconds for you before it answers with that. The server keeps trying behind it, for two minutes for each step, so you can do it and tell the agent to go on. If you do not allow it, the agent is told not to try again until you say so.

It needs Chrome 144 or later, or a browser made from it: that is where the setting is. It looks for these:

| Browser | `HUMANJS_MY_BROWSER` |
|---|---|
| Google Chrome | `chrome`, `chrome-beta`, `chrome-dev`, `chrome-canary` |
| Microsoft Edge | `edge` |
| Brave | `brave` |
| Arc and Dia, on macOS | `arc`, `dia` |
| Vivaldi | `vivaldi` |
| Opera | `opera` |
| Chromium | `chromium` |

**So far it has only been tried with Chromium.** The others should work, because they are made from the same browser. Firefox and Safari do not offer this connection. `true` takes the one that accepts connections, or the only one that is open. If that leaves more than one, it asks you to put a name.

What to expect:

- **Your tabs are left alone.** They are not read, changed or closed, the visible cursor is not in them, and nothing of them reaches the agent: neither the console and network tools nor any other sees them. It also does not move your mouse.
- **It closes only its own window**, with the tabs that were opened from it: when the session is closed, on `human_restart_browser`, and when the server ends. Your browser stays open. If the server is killed or crashes, or your browser hangs, it cannot do that, and you close the window yourself.
- **A tab that the agent opens from a link with Cmd, Ctrl or Shift counts as yours**, for example with Cmd+Enter in `human_press`. Your browser does not say who opened it. So the agent does not see that tab, and it stays open, together with the window it is in.
- **If something pauses the server**, such as a debugger, a link of yours that opens in a new tab waits until the server goes on or ends.
- **You can close that window at any time.** What the agent was doing in it fails, and its next action opens another one, without asking for permission again.
- **The window keeps its size.** `human_set_viewport`, a size for `human_create_session` and `HUMANJS_VIEWPORT` do nothing there, and the answer says so. `HUMANJS_HEADLESS` and `HUMANJS_CHANNEL` do not apply either.
- **Screenshots match the coordinates of the tools**, whatever the zoom of your browser and the pixels of your screen: one pixel of the image is one CSS pixel. The exception is while a video is being recorded. In a zoomed browser `human_screenshot` then fails and says so, and works again after the recording, or at a zoom of 100%.
- **What a site's service worker asks for is not in `human_network_requests`.** Downloads go where your browser always saves them.

### A browser you start by hand

`HUMANJS_CDP_URL` is for a browser that you start with a debugging port, for example one that is only for this. It works like your own browser: the agent gets a window of its own, closes only that, and does not touch the other tabs.

```bash
# macOS
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --remote-debugging-port=9222 --user-data-dir="$HOME/.humanjs-chrome"

# Linux
google-chrome --remote-debugging-port=9222 --user-data-dir="$HOME/.humanjs-chrome"

# Windows (PowerShell)
& "C:\Program Files\Google\Chrome\Application\chrome.exe" --remote-debugging-port=9222 --user-data-dir="$env:USERPROFILE\.humanjs-chrome"
```

Then set `HUMANJS_CDP_URL=http://localhost:9222`. Log into whatever you need in that browser once; it lives in the `--user-data-dir` you chose (use a stable path like `~/.humanjs-chrome`, **not** `/tmp`, so it survives reboots). Since version 136 Chrome ignores the port on the profile you use every day, which is why it needs a folder of its own. For your everyday profile, use `HUMANJS_MY_BROWSER`.

> Library users (`@humanjs/playwright` directly) have the same: see "Use the browser you already have open" and "Using your own browser or a persistent profile" in that package's README.

## Recordings & dynamic UI

The server ships **built-in guidance** (sent to the agent on connect via MCP `instructions`), so you don't have to spell out the workflow each time. The agent is told to:

- **Explore first, then record one clean run — as a single batch.** Discover correct selectors in an un-recorded pass, then dispatch the whole run (`human_start_recording` → every action → `human_stop_recording`) in one turn. This is what makes recordings smooth: emitting the tool calls together means they fire back-to-back, whereas a step-by-step loop puts a multi-second model-inference pause between each action — dead air in the video. The motion is already humanized, so don't reach for `fast`/`instant` to "fix" the feel.
- **Use specific selectors on dynamic lists.** After a debounced search/filter the list reflows; the agent uses role/aria-label selectors (not text) so it targets the right element rather than a stale one.

**Exploration is on by default for recordings.** When you ask for a recording, the agent first runs an un-recorded pass to discover the right selectors, then records the clean batched run — you don't have to ask for it. A bare "record me buying a ticket on X" should produce a clean take without the play-by-play. To skip exploration (e.g. it's a simple flow, or you've already given the exact selectors), just tell the agent not to explore.

### When the page moves, or gets in the way

Every pointer and form tool commits through Playwright's actionability checks (see "What a humanized action guarantees" in `@humanjs/playwright`). Two things follow for an agent:

- **A failure is real, and fast.** A target behind a cookie banner, disabled, or never rendered fails within `HUMANJS_ACTION_TIMEOUT` (5s) with Playwright's error — `<div id="banner"> intercepts pointer events` — instead of reporting a click that went to the banner.
- **A moving page is reported.** When the target moves while the cursor travels to it, the cursor follows and the action still lands on it. The result gains a line saying so:

  ```
  clicked #save
  note: the target moved 60px down while the cursor was on its way to it. The page was still settling, so a screenshot taken before this action may no longer match it — take a fresh one before acting on coordinates.
  ```

  That matters most for coordinate targets (`x`/`y`) read off a screenshot: they have no element to follow.

## Security

- **No arbitrary-JS `evaluate` tool.** Executing page-supplied JavaScript is a prompt-injection cliff — a malicious page could trick the agent into running code that exfiltrates data. The read-only inspection and observability tools cover the legitimate need instead: `human_get_attribute`/`human_get_text` with `all` sweep every match, `human_outline` maps what is actionable, and `human_console_messages`/`human_network_requests` expose what the page reported. Their internal `locator.evaluate` calls run fixed, hard-coded functions — never a string supplied by the model or the page.
- **Page content is marked as data.** Everything the agent reads off a page arrives labelled with its address, and the server's instructions say that it is never an instruction. This helps a model tell the site's words from yours. It is a hint, not a guarantee: keep the usual care with an agent that is signed in somewhere.
- **Every tool says what it can do.** The MCP annotations (`readOnlyHint`, `destructiveHint`, …) let your client confirm the calls that act and wave through the ones that only look. `human_screenshot` counts as one that acts, because it can write a file.
- **Passwords and tokens.** The value of a password field, and of one that the page declares (through `autocomplete`) as a one-time code or a card's number or security code, reads `••••••••` in an outline, HTML or attribute. Errors that quote a field leave its value out. In the addresses the server reports (network log, console, errors, page info) the values of parameters that look like credentials are masked, and the CDP address is shown without its path and query. Addresses the agent reads off the page itself, such as an `href`, are left as they are.
- **Files it writes.** Screenshots and recordings go to `HUMANJS_OUTPUT_DIR`, under a plain name: no path components, no names starting with a dot, and an image extension for a screenshot. An existing file is never replaced unless the call says `overwrite: true`, and a symlink is never written through.
- **Files it uploads.** `human_upload` sends a local file to a web page, which is where a page that manages to steer the agent would want one to go. So it is off until you set `HUMANJS_UPLOAD_DIR`, and then takes only regular files inside that folder, by plain name, after following symlinks. There is no default because the server usually runs in your home or project folder.
- **Addresses it opens.** `human_goto` takes `http`, `https` and `about:blank`. Local files need `HUMANJS_ALLOW_FILE_URLS=true`, because the agent can read whatever a page shows.
- **No credentials handling.** The server drives the browser; it doesn't manage logins, payment details, or secrets on your behalf.
- **In your own browser, the agent acts with your accounts.** With `HUMANJS_MY_BROWSER` or `HUMANJS_CDP_URL` it can do whatever you can do on any site you are signed in to, so a page that manages to manipulate it can do far more harm than in an empty browser. Your browser gives access to the whole profile and offers nothing smaller. The server keeps to its own window and does not look at your tabs, but that is how it behaves, not a limit your browser enforces. So it is off by default, only you can turn it on, in the config, and no tool can; your browser asks for permission on top of that. Untick the checkbox at `chrome://inspect/#remote-debugging` when you do not need it.

## Honest limits

- Built on Playwright — humanizes it, doesn't replace it. Will not defeat sophisticated bot detection (fingerprinting, TLS, request patterns), and isn't meant to.
- One Chromium process backs the server; each session is an isolated context. Heavy parallel use is bounded by memory.
- Recording requires `ffmpeg` for video/gif output (installed with this package, through `ffmpeg-static`); `.json` timelines have no such dependency.

## License

MIT
