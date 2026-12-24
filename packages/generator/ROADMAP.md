# @humanjs/generator — roadmap

Tracks what ships in the first release and what's deliberately deferred. Vision lives in [`docs/DESIGN.md`](../../docs/DESIGN.md#generator-humanjsgenerator-v2); this file is the execution plan.

## v0.1 (in progress)

The first published release. Milestones, each independently testable:

1. **Scaffold** — package shell (mirrors `@humanjs/mcp`) + additive `generateHumanJS` / `generatePlaywrightTest` export from `@humanjs/playwright`. _(done)_
2. **CLI + browser launch + local server** — `npx @humanjs/generator <url>` opens a real Chromium window and a localhost-only dashboard (HTTP + WebSocket) that reports "connected". _(done)_
3. **Capture + ranked selector inference** — an injected content script records click / type / scroll / navigation as `TimelineEvent`s and streams them live. `selectors.ts` ranks candidates (ARIA role + accessible name → label → text → test id → CSS → XPath) and is unit-tested against a fixture DOM. _(done)_
4. **Export layer** — curated `Timeline` → `.spec.ts` / `.ts` via the shared codegen, including **assertion rendering** and **secret → `process.env.*` substitution**. e2e: record a fixture flow, export, run the generated spec. _(done)_ The placeholder dashboard now shows a live code preview and Export buttons; the codegen learned to render explicit `assert` events (`@humanjs/playwright`).
5. **Full editor UI** (Vite + React SPA, bundled into the package) — _(done)_
   - delete / reorder (drag) / relabel steps, edit captured text
   - per-step **selector picker** (choose among ranked candidates)
   - **point-and-add assertions** (`toBeVisible` / `toHaveText` / `toHaveURL`)
   - **secret-field toggle** (emit `process.env.X`)
   - **personality switcher** (`careful` / `fast` / `distracted` / `precise`)
   - **live code preview** — regenerated on every timeline mutation
6. **Polish + README + DESIGN cross-link**, then a `minor` changeset to publish `0.1.0`. _(done)_

## v0.2+ (deferred follow-ups)

Each adds a real subsystem, so they stay out of the first cut:

- ~~**In-app replay / verify**~~ — _shipped._ A **Run** button replays the curated recording in a fresh, capture-free window via `replayTimeline` (`@humanjs/playwright`) and shows per-step pass / fail plus an overall result banner, closing the record → edit → green loop. In-process replay (not spawning `playwright test`) so it works regardless of the project's deps; stops at the first failure; cancellable.
- ~~**Video + GIF export**~~ — _shipped._ **Export .mp4 / .gif** buttons replay the curated recording in a fresh window via `recordReplay` (`@humanjs/playwright`) — capturing frames and assembling them with the recorder's `toVideo` / `toGif` pipeline — and write a clean video of exactly the flow (no fumbles). Cursor visible; reuses the Run busy-guard.
- **Insert / re-record mid-timeline** — append or splice new actions into an existing recording without starting over.
- ~~**`human.selectText(target)` primitive + capture**~~ — _shipped._ Text-selection primitive (`@humanjs/core` + `@humanjs/playwright` + MCP + codegen) plus recorder capture. Whole-element highlights record a plain `selectText`; partial highlights record `selectText(target, { text })` with the exact substring, reproduced by finding that text inside the element (not by coordinates).
- **Iframes and other tabs** — steps from them are recorded and marked, and do not replay. Replaying them needs selectors that go through a frame, and a replay that follows a new tab.
- **Date, time, month, week and color fields** — the value is recorded in the form `locator.fill()` takes, and no HumanJS primitive sets one yet.

## Deliberately out of scope

- **LLM-named selectors / AI step descriptions** — the role + accessible-name inference is sufficient and adds no API-key dependency or per-run cost.
- **MCP tool surface** — the generator is a CLI dev-tool, not a runtime primitive an agent composes; per the repo's "consider the MCP surface" rule, it intentionally ships no MCP tools.
- Anything framed around stealth, fingerprint masking, proxy rotation, captcha bypass, or "undetectable" automation — these are project-wide [non-goals](../../CLAUDE.md).
