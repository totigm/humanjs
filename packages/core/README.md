# @humanjs/core

<p>
  <a href="https://www.npmjs.com/package/@humanjs/core"><img alt="npm" src="https://img.shields.io/npm/v/@humanjs/core"></a>
  <a href="https://www.npmjs.com/package/@humanjs/core"><img alt="downloads" src="https://img.shields.io/npm/dt/@humanjs/core"></a>
  <a href="https://github.com/totigm/humanjs"><img alt="GitHub" src="https://img.shields.io/badge/GitHub-totigm%2Fhumanjs-181717?logo=github"></a>
  <a href="https://github.com/totigm/humanjs/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/totigm/humanjs/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/totigm/humanjs/blob/main/LICENSE"><img alt="license" src="https://img.shields.io/npm/l/@humanjs/core"></a>
  <a href="https://humanjs.dev"><img alt="website" src="https://img.shields.io/badge/website-humanjs.dev-emerald"></a>
</p>

The core of [HumanJS](https://humanjs.dev): personality system, timing math, types, and the plugin contract.

> Most users don't install this package directly. Install [`@humanjs/playwright`](https://www.npmjs.com/package/@humanjs/playwright) instead, which depends on this.

## Install

```bash
pnpm add @humanjs/core
```

## Authoring a personality

A `Personality` is plain, immutable data — it describes the *rhythm and shape*
of humanization (mouse curvature, typing delays, reading speed, dwell) without
owning any randomness. The `Personality` type is exported and stable, so anyone
can build one and pass it to `createHuman({ personality })`.

The simplest form extends a built-in preset and overrides only what you want:

```ts
import type { PersonalityExtension } from '@humanjs/core';

export const grandma: PersonalityExtension = {
  extends: 'careful',
  name: 'grandma',
  speed: 1.7, // ~70% slower overall
  mouse: { curvature: 0.95, overshootProbability: 0.4 },
  typing: { baseDelayMs: 240, thinkPauseProbability: 0.4, typoProbability: 0.08 },
  reading: { wpm: 130 },
};
```

You can also export a fully built `Personality` (every facet specified) — useful
when you don't want to inherit from a preset. Compose presets with `blend()`,
and resolve any config to a flat `Personality` with `resolvePersonality()`. It
throws on a preset name that doesn't exist, listing the ones that do; use
`isPresetName()` to check a name from a config file first.

### The settings

Every setting, with what each preset uses. Times are in milliseconds.
Probabilities go from 0 to 1. A jitter is a fraction: `0.2` varies the value
beside it by up to 20% either way.

| Setting | What it is | `careful` | `fast` | `distracted` | `precise` |
|---|---|:-:|:-:|:-:|:-:|
| `speed` | Multiplies every time below. Higher is slower | 1 | 0.5 | 1.3 | 1 |
| `mouse.curvature` | How far the cursor's path bends: 0 is a straight line | 0.4 | 0.25 | 0.6 | 0.2 |
| `mouse.travelTimeMs` | Travel time for each 1000 px | 450 | 250 | 600 | 380 |
| `mouse.travelTimeJitter` | Jitter of the travel time | 0.15 | 0.1 | 0.35 | 0.05 |
| `mouse.overshootProbability` | Chance of passing the target and coming back | 0.05 | 0.03 | 0.15 | 0.005 |
| `mouse.misclickProbability` | Chance of stopping beside the target before the click. Nothing is clicked there | 0.01 | 0.005 | 0.05 | 0.001 |
| `mouse.clickSpread` | How far clicks land from the center: the standard deviation, as a fraction of the target's size | 0.125 | 0.15 | 0.17 | 0.1 |
| `typing.baseDelayMs` | Time between keys | 140 | 130 | 180 | 110 |
| `typing.delayJitter` | Jitter of the typing times | 0.3 | 0.25 | 0.5 | 0.1 |
| `typing.typoProbability` | Chance of a typo, per letter | 0.02 | 0.015 | 0.06 | 0.003 |
| `typing.typoCorrectionProbability` | Chance of correcting a typo. Below 1, some stay in the field | 1 | 1 | 1 | 1 |
| `typing.thinkPauseProbability` | Chance of a longer pause, per character | 0.08 | 0.02 | 0.18 | 0.03 |
| `typing.thinkPauseMeanMs` | Length of that pause | 400 | 150 | 700 | 200 |
| `reading.wpm` | Words per minute | 220 | 350 | 180 | 250 |
| `reading.jitter` | Jitter of the reading time | 0.2 | 0.15 | 0.4 | 0.08 |
| `scroll.segmentsPerKpx` | Wheel events for each 1000 px | 55 | 40 | 55 | 50 |
| `scroll.segmentDelayMs` | Time between wheel events | 14 | 8 | 18 | 11 |
| `scroll.segmentDelayJitter` | Jitter of that time | 0.3 | 0.2 | 0.5 | 0.1 |
| `scroll.pauseProbability` | Chance of a pause, per wheel event | 0.1 | 0.025 | 0.18 | 0.025 |
| `scroll.pauseMs` | Length of that pause | 200 | 100 | 280 | 130 |
| `scroll.pauseMsJitter` | Jitter of that pause | 0.4 | 0.3 | 0.5 | 0.1 |
| `scroll.overshootProbability` | Chance of scrolling too far and coming back | 0.05 | 0.02 | 0.25 | 0 |
| `scroll.overshootRatio` | How much too far, as a fraction of the distance. At most 0.5 | 0.16 | 0.1 | 0.25 | 0 |
| `dwell.preClickMs` | Pause over the target before the click | 120 | 50 | 200 | 80 |
| `dwell.preClickJitter` | Jitter of that pause | 0.3 | 0.25 | 0.5 | 0.1 |
| `dwell.postActionMs` | Pause after an action | 90 | 40 | 250 | 60 |
| `dwell.postActionJitter` | Jitter of that pause | 0.3 | 0.25 | 0.5 | 0.1 |

### Publish it as a community package

Personalities are a first-class extension point. To share one, publish a package
named **`@yourname/personality-<name>`** whose entry exports the object:

```ts
// @yourname/personality-grandma
export { grandma } from './grandma';
```

```ts
// consumer
import { grandma } from '@yourname/personality-grandma';
import { createHuman } from '@humanjs/playwright';

const human = await createHuman(page, { personality: grandma });
```

A runnable example lives in [`examples/personality-grandma.ts`](https://github.com/totigm/humanjs/blob/main/examples/personality-grandma.ts).

## Writing a plugin

A `HumanPlugin` is a plain object with optional lifecycle hooks the host calls
around every action. Hooks observe: they can't transform or stop an action, and
run in registration order; each may be sync or async.

```ts
import type { HumanPlugin } from '@humanjs/core';

const logger: HumanPlugin = {
  name: 'logger',
  install: (ctx) => console.log(`personality: ${ctx.personality.name}`),
  beforeAction: (action) => console.log(`▶ ${action.type}`, action.params),
  afterAction: (action, result) => console.log(`✓ ${action.type} — ${result.durationMs}ms`),
  onError: (action, error) => console.error(`✕ ${action.type}`, error),
};

const human = await createHuman(page, { plugins: [logger] });
```

A hook that throws never changes the outcome of an action, and does not keep the
other plugins from being called. It is reported once per plugin and hook, as a
console warning. An error in `install` does fail the creation of the session.

`install` receives a `PluginContext` (the resolved `personality`, the session's
seeded `rng`, and its `pointer`). `afterAction` receives an `ActionResult`: the
`type`, its `durationMs`, any `targetShifts`, and for a scroll, read or click
the adapter's own result as `value`. Text that was typed or read is never in it.
A runnable example lives in
[`examples/plugin-logger.ts`](https://github.com/totigm/humanjs/blob/main/examples/plugin-logger.ts).

## License

MIT
