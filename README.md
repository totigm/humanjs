<p align="center">
  <img src="./.github/banner.jpg" alt="HumanJS — humanize your browser automation" width="640">
</p>

<h1 align="center">HumanJS</h1>

<p align="center">
  <b>Humanize browser automation for AI agents, QA tests, and demos.</b><br>
  <sub>Playwright that moves, types, scrolls, and reads like a real person.</sub>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@humanjs/playwright"><img alt="npm" src="https://img.shields.io/npm/v/@humanjs/playwright"></a>
  <a href="https://github.com/totigm/humanjs/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/totigm/humanjs/actions/workflows/ci.yml/badge.svg"></a>
  <a href="#license"><img alt="license" src="https://img.shields.io/npm/l/@humanjs/playwright"></a>
  <a href="https://humanjs.dev"><img alt="website" src="https://img.shields.io/badge/website-humanjs.dev-emerald"></a>
  <a href="https://github.com/totigm/humanjs/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/totigm/humanjs?style=flat"></a>
</p>

<p align="center">
  <img src="./.github/demo.gif" alt="A cursor curving across a form, typing an email with uneven rhythm, and clicking a button — all driven by HumanJS" width="820">
</p>

<p align="center">
  <sub>Curved cursor paths, typing with real rhythm, reading pauses. This GIF is not a mockup — it is a HumanJS session, recorded and exported by <code>@humanjs/recorder</code>. Regenerate it with <code>pnpm demo:readme</code>.</sub>
</p>

---

## Try it without a project

```bash
npx @humanjs/cli demo https://your-app.com
```

A real browser opens on your page, reads the heading, scrolls in stages, and drifts the cursor over a link — the way a person skims. It never clicks, so it will not navigate away, submit a form, or fire a side effect on your site. Swap `demo` for `compare` and it records the same tour twice, straight Playwright next to HumanJS, into one side-by-side video.

Add `--my-browser` and it happens in a window of the browser you already have open, signed in to what you are signed in to. It is off unless you ask for it, because whatever runs there acts with your accounts. [How it works](./packages/playwright/README.md#use-the-browser-you-already-have-open).

No project, no config, no code. `check`, `replay`, `run`, and recording to video, GIF, or a Playwright test are in [`@humanjs/cli`](./packages/cli/README.md).

> It drives a local Chromium through Playwright, and the first run downloads it for you, once (`HUMANJS_AUTO_INSTALL=false` to do it by hand instead). And the package is `@humanjs/cli` — plain `npx humanjs` reaches an unrelated one.

## Why

Playwright drives a page faster than anyone uses it. The cursor teleports, fields fill at once, and nothing waits to be read. For most automation that is what you want. It gets in the way when the pace is part of the job:

- **AI agents** whose work somebody watches, reviews, or takes over
- **QA tests** where race conditions, debounced inputs, or animation states only break at real-user pace
- **Demos and walkthroughs** a viewer has to be able to follow
- **Onboarding recordings** that show the product the way people use it

HumanJS makes interactions feel natural. Curved mouse paths. Typing rhythm with hesitation. Reading dwell time based on word count. Configurable personalities. Drop-in for Playwright.

## What HumanJS is not

A stealth tool. We do not ship:

- ❌ Captcha solvers
- ❌ Fingerprint masking
- ❌ Proxy rotation
- ❌ "Undetectable" promises

Sophisticated anti-bot systems will still detect us. We reduce friction for legitimate use cases — and we say no to the rest by design. If you need evasion tooling, you want a stealth plugin, not HumanJS.

## Install

```bash
npm install @humanjs/playwright
# or
pnpm add @humanjs/playwright
```

## Quick start

```ts
import { chromium, createHuman } from '@humanjs/playwright';

const browser = await chromium.launch();
const page = await browser.newPage();

const human = await createHuman(page, {
  personality: 'careful',  // careful | fast | distracted | precise
  seed: 'session-42',      // deterministic for tests
  speed: 'human',          // human | fast | instant
});

await human.goto('https://your-app.com/login');
await human.type(page.getByLabel('Email'), 'gonzalo@example.com');
await human.paste(page.getByLabel('Password'), process.env.PW!);
await human.check(page.getByLabel('Remember me'));
await human.click(page.getByRole('button', { name: 'Sign in' }));
await human.read(page.getByText('Welcome back'));
await human.scroll('natural');
```

Everything that's not specified humanizes by default. A target is a Playwright `Locator`, or any selector string `page.locator()` accepts: `'role=button[name="Sign in"]'`, `'text=Welcome back'`, `'#email'`. Prefer roles and accessible names, which is how a person finds things. Determinism via `seed`. CI-friendly via `speed: 'instant'`.

## Personalities

```ts
await createHuman(page, { personality: 'careful' });    // slow, precise, few mistakes
await createHuman(page, { personality: 'fast' });       // quick but still natural
await createHuman(page, { personality: 'distracted' }); // scrolls back, retypes, hovers
await createHuman(page, { personality: 'precise' });    // minimal noise, smooth motion
```

Extend, override, or blend:

```ts
await createHuman(page, {
  personality: { extends: 'careful', typing: { typoProbability: 0.1 } },
});

await createHuman(page, {
  personality: blend('careful', 'distracted', 0.3),
});
```

Or build your own and publish it as `@yourname/personality-*`. The full `Personality` type is exported and stable.

## AI agent integrations

Drive a humanized browser straight from your AI agent via the **MCP server** — works with Claude Code, Claude Desktop, Cursor, Codex, Cline, and any other MCP client. Register it in one command:

```bash
claude mcp add humanjs -- npx -y @humanjs/mcp
```

…or one-click for Cursor:

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/install-mcp?name=humanjs&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBodW1hbmpzL21jcCJdfQ==)

Every action the agent takes goes through HumanJS without changing your agent code. See [`@humanjs/mcp`](./packages/mcp/README.md) for the full tool catalog and per-client config.

**Writing HumanJS by hand with an AI coding assistant?** Install the skill so Claude Code, Cursor, and Codex know the API:

```bash
npx @humanjs/skill            # this project
npx @humanjs/skill --global   # every project (~/.claude/skills, ~/.codex/AGENTS.md)
```

Drops the HumanJS skill into your project (`.claude/skills/`, `.cursor/rules/`, or `AGENTS.md`) — or, with `--global`, into your home dir for every project. See [`@humanjs/skill`](./packages/skill/README.md). (The MCP server *runs* a humanized browser; the skill teaches an agent to *write* HumanJS.)

## Recorder

```ts
const recording = await human.record(async () => {
  await human.goto('https://your-app.com/checkout');
  await human.type('role=textbox[name="Card number"]', '4242424242424242');
  await human.click('role=button[name="Buy now"]');
});

await recording.toVideo('checkout.mp4');          // mp4 / webm of the session
await recording.toGif('checkout.gif');            // palette-optimized gif for README embeds
await recording.toTimeline('checkout.json');      // structured JSON for analysis
await recording.toHumanJS('checkout.ts');         // runnable HumanJS script
await recording.toPlaywright('checkout.spec.ts'); // @playwright/test spec (humanized)
```

Video and GIF need ffmpeg, which `@humanjs/playwright` does not install for you: `npm install ffmpeg-static`, or [another way to provide it](./packages/playwright/README.md#getting-ffmpeg). The other formats need nothing.

Replay a recorded timeline against a live page — driven through the same humanized
primitives, with per-step pass/fail and stop-at-first-failure (no `@playwright/test` needed):

```ts
import { replayTimeline } from '@humanjs/playwright';

const result = await replayTimeline(page, recording.timeline, {
  onStep: ({ index, status }) => console.log(`${index}: ${status}`),
});
console.log(result.status); // 'pass' | 'fail'
```

Or replay a timeline **while capturing frames** and export the clean run as video/gif —
`recordReplay` is the timeline twin of `human.record()`:

```ts
import { recordReplay } from '@humanjs/playwright';

const clip = await recordReplay(page, recording.timeline); // replays + captures, cursor visible
await clip.toGif('demo.gif');
await clip.toVideo('demo.mp4');
```

Or one-call for the simple case (browser/page lifecycle handled for you):

```ts
import { record } from '@humanjs/recorder';

await record({ output: 'demo.mp4' }, async (human) => {
  await human.goto('https://your-app.com');
  await human.type('#search', 'humanjs');
  await human.press('Enter');
});
```

Or skip writing the script entirely — record it visually:

```bash
npx @humanjs/generator https://your-app.com
```

`@humanjs/generator` opens a real Chromium window and a local (loopback-only) dashboard. As you click, type, scroll, and select text, each action is captured with a **role-first selector** (accessible name + role — the way a person sees the page, not a brittle CSS path) and streams into a live editor as a step. There you can:

- **reorder** (drag), **relabel**, and **delete** steps, and edit captured values
- pick a **selector** per step from the ranked candidates
- **point-and-add assertions** (`toBeVisible` / `toHaveText` / `toHaveURL`)
- mark a field as a **secret** so the exported code reads it from an environment variable (passwords are always masked)
- switch the **personality** (`careful` / `fast` / `distracted` / `precise`)

Hit **Run** to replay the recording in a fresh window and watch each step go green or red — verify it passes before you export. When it looks right, export a `@playwright/test` spec (`.spec.ts`) or a standalone HumanJS script (`.ts`) — it runs through the same codegen the library ships, so generated tests stay in lockstep — or export an **`.mp4` / `.gif`** of the clean replayed flow for a demo or tutorial.

## In tests

Use the `@humanjs/playwright/test` fixture — it extends Playwright's `test` with a ready-to-use `human`, seeded from the test title and instant in CI, humanized locally. No boilerplate:

```ts
import { test, expect } from '@humanjs/playwright/test';

test('checkout flow', async ({ human, page }) => {
  await human.goto('/');
  await human.click(page.getByRole('button', { name: 'Buy now' }));
  await expect(page).toHaveURL(/checkout/);
});
```

The seed (the test title) makes runs deterministic; `speed: 'instant'` in CI keeps the suite fast, full humanization runs locally. Customize per file or project: `test.use({ humanOptions: { personality: 'distracted' } })`.

Prefer to wire it yourself? Create the human explicitly:

```ts
import { test, expect } from '@playwright/test';
import { createHuman } from '@humanjs/playwright';

test('checkout flow', async ({ page }) => {
  const human = await createHuman(page, {
    seed: test.info().title,
    speed: process.env.CI ? 'instant' : 'human',
  });
  await human.goto('/');
  await human.click(page.getByRole('button', { name: 'Buy now' }));
  await expect(page).toHaveURL(/checkout/);
});
```

## Packages

Each is versioned and published on its own under `@humanjs/*`.

| Package | What it is |
|---|---|
| [`@humanjs/playwright`](./packages/playwright/README.md) | The main API — `createHuman(page)` and every humanized primitive |
| [`@humanjs/core`](./packages/core/README.md) | Personalities, timing math, and the plugin contract |
| [`@humanjs/recorder`](./packages/recorder/README.md) | A session as mp4, GIF, JSON timeline, Playwright test, or HumanJS script |
| [`@humanjs/cli`](./packages/cli/README.md) | `npx @humanjs/cli` — demo, compare, check, replay, run; no project to set up |
| [`@humanjs/mcp`](./packages/mcp/README.md) | MCP server, so AI agents drive the same primitives |
| [`@humanjs/skill`](./packages/skill/README.md) | Teaches Claude Code, Cursor, and Codex to write HumanJS |
| [`@humanjs/generator`](./packages/generator/README.md) | `npx @humanjs/generator <url>` — record a flow by clicking through it |

## Compared to alternatives

| | HumanJS | Playwright | ghost-cursor |
|---|:-:|:-:|:-:|
| Mouse trajectories | ✅ | ❌ | ✅ |
| Typing rhythm | ✅ | ❌ | ❌ |
| Reading dwell | ✅ | ❌ | ❌ |
| Scroll humanization | ✅ | ❌ | ✅ |
| Personalities | ✅ | ❌ | ❌ |
| Session recorder + code export | ✅ | partial | ❌ |
| AI agent integration (MCP server) | ✅ | ❌ | ❌ |
| Playwright-native | ✅ | ✅ | ❌ (Puppeteer) |
| Deterministic via seed | ✅ | n/a | ❌ |

ghost-cursor pioneered humanized mouse paths and is excellent at what it does. HumanJS is for the broader job: humanizing entire interaction sessions in Playwright, with first-class support for AI agents and QA suites.

## Honest limits

- HumanJS **will not** defeat sophisticated bot detection (fingerprinting, TLS analysis, request patterns).
- HumanJS slows down test runs unless you use `speed: 'fast'` or `speed: 'instant'`.
- HumanJS is Playwright-first. Puppeteer support is on the roadmap, not v1.
- HumanJS does **not** rotate proxies, spoof fingerprints, or solve captchas. We will not add these. Open an issue and we'll close it.

## Roadmap

- [x] Mouse + scroll + typing + reading primitives
- [x] Personalities (careful, fast, distracted, precise) + blend / extend
- [x] Session recorder → mp4 / GIF / JSON timeline
- [x] MCP server (`@humanjs/mcp`) for AI agents
- [x] Recorder code export (Playwright / HumanJS)
- [x] AI coding-agent skill (`@humanjs/skill`)
- [x] Visual generator (`@humanjs/generator`)
- [x] CLI (`@humanjs/cli`) — try it on any page with no project
- [x] Plugin system + community personality authoring (`@yourname/personality-*`)
- [x] Touch on mobile contexts: taps, swipes, and no hover
- [ ] Recipes (`@humanjs/recipes`) for common flows
- [ ] Puppeteer adapter (`@humanjs/puppeteer`)

See [`ROADMAP.md`](./ROADMAP.md) for what is in flight, what is blocked upstream, and what will never be built.

## Contributing

We welcome PRs that:

- Improve interaction realism
- Add primitives for new behaviors (keyboard shortcuts, drag-and-drop, right-click menus, etc.)
- Publish personalities or recipes
- Build agent adapters

We do not accept PRs that:

- Implement captcha solvers, fingerprint masking, or proxy management
- Position HumanJS as a stealth tool

See [CONTRIBUTING.md](./CONTRIBUTING.md) to get started, and please follow our [Code of Conduct](./CODE_OF_CONDUCT.md). To report a security issue, see the [security policy](./SECURITY.md).

## Credits

The cubic Bezier path math behind humanized mouse trajectories is adapted from [ghost-cursor](https://github.com/Xetera/ghost-cursor) by [@Xetera](https://github.com/Xetera) (MIT-licensed). HumanJS humanizes a much broader surface — typing rhythm, reading dwell, scroll, the plugin system, personalities, AI-agent adapters — but the underlying coordinate generation builds on their solid foundation. See [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) for full attribution.

## License

MIT — see [LICENSE](./LICENSE).

---

<p align="center">
  <sub>Built by <a href="https://www.munoz.dev">Gonzalo Muñoz</a>.</sub>
</p>
