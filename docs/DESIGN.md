# HumanJS — Design Notes

Architectural reasoning behind HumanJS. Companion to the README — the README explains *what* the project is, this document explains *why* it's shaped this way.

## Use cases

Modern websites have become hostile to all browser automation, and detection systems can't distinguish between a scraper and an AI agent acting on a user's instructions. Cloudflare, DataDome, and PerimeterX read mouse trajectory and interaction rhythm — and they block on it.

Five categories of legitimate use where humanization matters:

1. **User-authorized AI agents** running routine tasks on behalf of their owner — booking flights, monitoring listings, filling forms — that get caught by interaction-timing heuristics.
2. **Agent product vendors** (Operator, Playwright MCP, and other agent frameworks) who don't want their tool banned from the open web because every flow looks robotic.
3. **QA tests** where race conditions, debounced inputs, and animation states only manifest at human pace. Robotic test runs hide real bugs by skipping the timing windows where they appear.
4. **Demo videos and product walkthroughs** that need to look human-paced. Robotic Playwright recordings break the suspension of disbelief in marketing material.
5. **Tutorial recordings and supervised agent monitoring** — a 50-actions-per-second agent is unwatchable. Humanization makes review sessions legible.

What HumanJS deliberately does *not* do: defeat sophisticated bot detection. Stealth tooling — captcha solvers, fingerprint masking, proxy rotation, TLS-level masking — is out of scope, refused on principle, and will not appear on the roadmap. The audience is people building legitimate automation.

## Competitive landscape

The closest existing project is **ghost-cursor**: Puppeteer-only, focused on coordinate generation (Bezier curves + Fitts's Law). Excellent at what it does, MIT-licensed, well-maintained.

HumanJS does not compete with ghost-cursor on coordinate math. The math is sound and reusable: HumanJS reimplements its path approach in TypeScript over a seeded generator, with [credit](../THIRD_PARTY_NOTICES.md). The differentiation is everything *above* the coordinate math:

- Native Playwright integration (Playwright is now the dominant stack for testing and AI agents)
- Typing rhythm, reading dwell, scroll behavior — interaction layers ghost-cursor doesn't address
- Personality system with seedable determinism
- Session recorder with multi-format export
- AI agent integration via an MCP server
- Plugin system for third-party extensions

### Why HumanJS is not framed as "an alternative to ghost-cursor"

Ghost-cursor's positioning leans toward scraping evasion. That tone defines its audience: most installs serve anti-bot use cases. Trying to be a better ghost-cursor inherits that audience.

The Playwright + AI-agent slice is a different shelf in the same store. Same humanization code, different audience, different reputation. By positioning around AI agent vendors and QA, HumanJS attracts users who ship products and recommend libraries in respectable contexts.

## Architecture decisions

### Monorepo with independent package versioning

pnpm workspaces, with Turborepo for task orchestration and Changesets for releases. Each package versions independently.

Independent versioning matters: the recorder and the Playwright adapter evolve at different rates. Locked versions across the whole product would mean shipping no-op bumps every release.

### Playwright-first

Playwright has passed Puppeteer for testing and is the de facto AI-agent stack — Playwright MCP and most agent frameworks build on it. Building on Playwright first opens the larger audience. Puppeteer is a roadmap adapter, not v1 scope.

### Plugin system from day one

The most important architectural decision. Even if v1 ships no plugins, the contract must exist:

```ts
interface HumanPlugin {
  name: string;
  install?(context: PluginContext): void | Promise<void>; // { personality, rng, pointer }
  // hooks: beforeAction, afterAction, onError — they observe, they do not change an action
}

await createHuman(page, { plugins: [...] });
```

Without it, every future feature requires core API churn. With it, the community can extend behavior cleanly, and HumanJS evolves without breaking changes.

In v1 plugins observe. A hook learns what an action is about to do and how it went; it cannot change the action, add a primitive, or make one fail, and that holds when the hook itself throws. An agent or a test has to be able to trust that a click which landed is reported as a click that landed, whatever logger is installed. Hooks that transform actions are left until something real needs them: the contract can grow, and it could not take that promise back.

### Personalities as a first-class, exported type

The `Personality` type is published from `@humanjs/core` with a stable contract from v1. Anyone can ship `@anything/personality-*`. This is a compounding distribution vector: each community personality is a small surface that points back at the core.

Built-in presets are deliberately limited to four: `careful`, `fast`, `distracted`, `precise`. Depth over breadth — the rest belongs to the community.

### Determinism via seed

Every random call threads through a seeded PRNG. `{ seed: 'x' }` produces identical trajectories every run.

Without this, HumanJS can't be used in snapshot tests — which kills the QA audience. With it, snapshot tests of personality outputs become the regression suite, and CI runs are fully reproducible.

### Speed modes

Three modes: `human` (full humanization, default), `fast` (humanized but accelerated), `instant` (bypass all humanization — straight Playwright).

`instant` mode is what makes HumanJS safe to drop into existing test suites. No team has to choose between humanization and CI speed: humanize locally for catching real-user bugs, run instant in CI for fast pipelines.

### Humanized motion, Playwright's dispatch

A humanized action has two halves: getting there, and committing. Only the first is ours.

The approach — path, velocity, dwell, the occasional near-miss — is drawn with raw mouse moves, because that is the only way to draw it. The commit is handed back to Playwright: `locator.click()` / `locator.hover()` at the spot the cursor came to rest on, never a press at raw coordinates.

The reason is time. A plain `locator.click()` measures and clicks in one step. A humanized one measures, travels for most of a second, and then clicks — and in that window a page can cover the target, disable it, or move it. Pressing at the coordinates measured before the walk would click whatever is at that pixel by then, and report success. Going through the locator gives the press Playwright's own actionability checks at the moment it happens, so a humanized action succeeds exactly when the plain one would and fails with the same error when it would not. `speed: 'instant'` and `speed: 'human'` must never disagree about whether a page works; this is what keeps them from doing so.

Before committing, the cursor looks again and follows a target that moved, so the correction is a visible walk rather than a jump at the moment of the press. Each correction is reported (`ActionResult.targetShifts`). The report matters more than the correction: the person this motion stands in for cannot re-aim mid-reach, so every reported shift is a place where a real user would have clicked the wrong thing. It is the one class of bug that only real-pace automation can observe.

Two deliberate exceptions. Raw `Point` targets are clicked as given — there is no element to check against, and the caller owns the coordinates. And the *drop* of a drag is not checked, because mid-drag the element under the cursor is the one being dragged; a "does the drop target receive events here" check would fail on precisely the interfaces drag exists for. What a drag does guarantee is that it ends: whatever goes wrong after the press, the button is released, away from the page's elements, so a failed drag is neither a click on its source nor a button held through the next action.

### Touch: one option, the same primitives

A phone is not a different API. `click` on a touch screen is a tap, `scroll` is a swipe, and a script written for a desktop context should run unchanged on a phone context — that is what lets one Playwright Test suite cover both kinds of project. So touch is one option, `pointer: 'auto' | 'mouse' | 'touch'`, and no `tap()` or `swipe()` primitives. A separate verb would make every script choose its device up front, which is the thing the context already decides.

`'auto'` asks Playwright, not the page. It runs a trial tap against a selector that cannot match: on a context without `hasTouch`, Playwright refuses taps immediately; on one with it, the trial just times out. `navigator.maxTouchPoints` and `pointer: coarse` were rejected as signals — a touchscreen laptop reports both on a desktop context, where every tap would then throw.

A finger has no path, so the reach keeps its *time* — the same distance-based travel, the same pre-press dwell — and dispatches nothing until the press. The press goes through `locator.tap()` for the same reason the mouse goes through `locator.click()`: actionability at the moment of contact, and the same re-measure and `targetShifts` report when the target moved during the reach. There is no misclick on touch; the mouse near-miss is a cursor skidding past a target on its way there, and a finger does not travel across the page.

Touch has no hover, and HumanJS does not invent one. `hover` and `move` bring the target into view and take the time a hand would, and dispatch nothing. A page that hides something behind hover on a phone is the bug, and the honest result is that the script cannot find it either.

Swipes and drags are drawn with the Chrome DevTools Protocol's touch events, which reach the page as trusted input with real scrolling behind them. Synthetic `TouchEvent`s from page script were rejected: untrusted, they scroll nothing and many handlers ignore them. CDP is Chromium-only, so elsewhere scroll falls back to plain scrolling in the same humanized steps and drag to the mouse drag Playwright would do. Each swipe stroke comes to rest before it lifts, so the browser adds no fling, and the page position is measured after every stroke and corrected — the slop that Chromium spends deciding a touch is a scroll is learned from the strokes, not hard-coded.

Only gestures the browser really honors are emulated. In emulated mobile Chromium a held touch fires no `contextmenu`, so `rightClick` stays Playwright's right-button click instead of becoming a long press the page never sees. Two taps at one spot do produce a `dblclick`, so `doubleClick` is a double tap.

## AI agent integrations

We evaluated thin `wrap()` adapters for the popular agent frameworks and decided against shipping them:

- **Browser Use** is Python-first — there's no clean way to wrap it from a TypeScript package.
- **Stagehand v3** went CDP-native: its `act()` / `agent()` dispatch raw Chrome DevTools Protocol input events through an internal engine ("understudy"), bypassing Playwright entirely. HumanJS humanizes by driving Playwright's `Page`, mouse and keyboard itself. In v3 the actions never pass through them, so a wrapper cannot humanize them. The only fallback (`observe()` to get an xpath, then execute it yourself via HumanJS) is a ~10-line user recipe, doesn't cover `agent()`, and isn't worth a maintained package.

So HumanJS integrates with AI agents through two surfaces, each targeting a different audience:

### `@humanjs/mcp` — MCP server

A standalone MCP server. AI agents that speak MCP (Claude with browser tools, Playwright MCP users, custom agents) connect to it as a tool provider:

```bash
npx @humanjs/mcp
# Exposes tools: human_click, human_type, human_read, human_start_recording, ...
```

It requires no code changes in the agent — any MCP-capable agent gets humanization for free.

### `@humanjs/skill` — coding-agent skill

A skill for Claude Code, Cursor, and Codex. When a developer uses an AI coding assistant to write Playwright tests, the skill activates and suggests HumanJS APIs. Distribution: skill registries for each ecosystem.

## Recorder and generator

Two related but distinct features.

### Recorder (`@humanjs/recorder`, v1)

In-code recording of a programmatic session, exportable to three formats:

```ts
const rec = await human.record(async () => {
  await human.goto('https://your-app.com/checkout');
  await human.click('role=button[name="Buy now"]');
});

rec.toVideo('checkout.mp4');           // for demos and bug repros
rec.toPlaywright('checkout.spec.ts');  // ready-to-commit test code
rec.toTimeline('checkout.json');       // structured analysis data
```

Three output formats because three audiences want different things: marketers want video, engineers want test code, agent builders want structured timelines for analysis.

### Generator (`@humanjs/generator`)

> **Shipping as of `0.1.0`.** See the package [README](../packages/generator/README.md) for usage and the [ROADMAP](../packages/generator/ROADMAP.md) for what's next. The design below is the original plan, now realized.

A standalone CLI — not an iframe-based recorder. (Iframe-based recorders are blocked by `X-Frame-Options` on most real sites; the pattern doesn't scale.)

Flow, similar to Playwright Codegen:

1. `npx @humanjs/generator <url>` launches a real Chromium window.
2. CLI also opens a local dashboard.
3. A content script in the page records clicks, keystrokes, scrolls, and navigation — with the CSS selectors and accessible names of each element.
4. Dashboard shows the recording timeline live — user can label steps, delete junk, reorder, edit text.
5. User picks a personality and exports a clean `.spec.ts` using HumanJS.

Differentiation from Playwright Codegen:

- Output uses HumanJS APIs (humanized clicks, typing, reading)
- Personality switcher in the UI — same recording, multiple shapes of output
- Edit-before-export UI (Playwright Codegen has none)
- Better selector inference: roles + accessible names + test IDs before CSS / XPath
- Annotations preserved in generated code
- Point-and-add assertions (`toBeVisible` / `toHaveText` / `toHaveURL`) and secret fields exported as `process.env.*`

It was deliberately held until v1 core was stable so the two didn't split focus. The editor (Vite + React) is bundled into the package and served by the CLI on a loopback port; the curated timeline runs through `@humanjs/playwright`'s codegen, so generated specs stay in lockstep with the library.

## Personalities — design rationale

The single most differentiated feature. The layered API:

```ts
// 1. Preset
{ personality: 'careful' }

// 2. Preset + targeted override
{ personality: { extends: 'careful', typing: { typoProbability: 0.1 } } }

// 3. Fully custom
{ personality: { speed, mouse, typing, reading, dwell } }

// 4. Composition
{ personality: blend('careful', 'distracted', 0.3) }

// 5. Community-published
import { grandma } from '@yourname/personality-grandma';
{ personality: grandma }
```

Each layer addresses a distinct case: presets for ergonomics, overrides for targeted tweaks, fully-custom shapes for unusual tests, blending for compositional cases, community packages for ecosystem growth.

Built-in presets stay limited to four. Adding more presets without strong justification dilutes them. The `@anything/personality-*` ecosystem is where breadth lives.

## Conventions

- TypeScript strict throughout. No `any` without an inline justification.
- ESM-first; dual-publish CJS where needed via `tsdown`.
- Public APIs use named exports only — never default.
- Internal types prefixed with `_` are unstable and undocumented.
- Tests `*.test.ts` colocated with source. What a browser has to confirm goes in `*.integration.test.ts`, run against real Chromium with `pnpm test:integration`.
- Conventional commits, one logical change per commit.
