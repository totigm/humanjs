# Contributing to HumanJS

Thanks for your interest in improving HumanJS! This guide covers how to get the monorepo running, the conventions we follow, and how to land a change.

By participating, you agree to abide by our [Code of Conduct](./CODE_OF_CONDUCT.md).

## Before you start: scope

HumanJS humanizes browser automation for **AI agents, QA tests, and demo/tutorial recordings**. Some things are deliberately out of scope and we will not merge them — captcha solving/bypass, fingerprint masking, proxy rotation, TLS/network stealth, "undetectable" framing, time-of-day variation, and AI-generated mouse trajectories. See the [non-goals](https://github.com/totigm/humanjs#what-humanjs-is-not) before opening a feature PR. If you're unsure whether an idea fits, open a [Discussion](https://github.com/totigm/humanjs/discussions) first.

## Prerequisites

- **Node** — version in [`.nvmrc`](./.nvmrc) (currently 22). `nvm use` picks it up.
- **pnpm** — pinned through `packageManager` in `package.json`. [Corepack](https://nodejs.org/api/corepack.html) picks it up: `corepack enable`.
- **Chromium**, for the demos and the real-browser tests: `pnpm --filter @humanjs/playwright exec playwright install chromium`.

## Getting started

```bash
git clone https://github.com/totigm/humanjs.git
cd humanjs
pnpm install
pnpm build      # build all packages once (turbo)
```

It's a [pnpm workspace](https://pnpm.io/workspaces) driven by [Turborepo](https://turbo.build/). Packages live in `packages/*`, runnable examples in `examples/`, and the landing page in `apps/web`. The package READMEs are the documentation.

## Development workflow

Common root scripts (all fan out across the workspace via turbo):

| Command | What it does |
|---|---|
| `pnpm build` | Build every package |
| `pnpm test` | Run unit tests (vitest) |
| `pnpm test:integration` | Run the suites that drive a real Chromium |
| `pnpm typecheck` | `tsc --noEmit` across packages |
| `pnpm lint` | Biome check |
| `pnpm lint:fix` | Biome check + autofix |
| `pnpm check:exports` | `publint --strict` on every package |
| `pnpm check:api` | Compare each library's public API with its report in `packages/*/api`. `pnpm api:update` accepts a change |
| `pnpm check:packed` | Pack every package, install the tarballs in an empty project, and use them |
| `pnpm test:integration` | The `*.integration.test.ts` suites, in a real Chromium |

To work on a single package, scope it. Packages use each other's build, so build what yours depends on first:

```bash
pnpm turbo run build --filter @humanjs/mcp...   # the package and everything it uses
pnpm --filter @humanjs/mcp test                 # its unit tests, once
pnpm --filter @humanjs/mcp test:watch           # or as you edit
```

- `pnpm demo:click` and the other `demo:*` scripts run `examples/` in a visible browser.
- `pnpm --filter @humanjs/web dev` serves the landing at http://localhost:3000.
- `pnpm --filter @humanjs/generator dev:dashboard` serves the generator's dashboard on its own.

## Before you commit

Run the same gate CI runs:

```bash
pnpm --filter @humanjs/playwright exec playwright install chromium   # once
pnpm verify
```

It takes a few minutes: it ends by rehearsing a release (`pnpm release:rehearse`) in a throwaway clone, against a registry on your machine. Nothing is published. While you work, the individual scripts above are quicker.

A [lefthook](https://github.com/evilmartians/lefthook) pre-commit hook runs Biome, and a commit-msg hook runs commitlint — so a malformed commit or unformatted file is caught locally.

## Commits

We use [Conventional Commits](https://www.conventionalcommits.org/) with a **lowercase subject** (enforced by commitlint):

```
feat(playwright): add human.rightClick()
fix(recorder): stop dropping frames on slow CI
docs: clarify CDP viewport limitation
```

Types: `feat`, `fix`, `docs`, `chore`, `refactor`, `test`. Keep each commit to **one logical change** — no squash-bombs.

## Changesets

If your change touches a **published package** (`@humanjs/*`), add a changeset so it gets a version bump and a changelog entry:

```bash
pnpm changeset
```

Pick the affected packages and a bump level (`patch` / `minor` / `major`), and write a short user-facing summary. CI fails a pull request that changes a published package and has none. If nobody who installs the package could notice the change (tests, comments, a refactor), say so with an empty one: `pnpm changeset --empty`. Changes that only touch `apps/*` (private), `examples/` or repo config don't need any. Maintainers release by merging the changesets-generated "Version Packages" PR.

## Tests

- Unit tests are **colocated** with the module they test (`src/<module>/<module>.test.ts`) and run with [vitest](https://vitest.dev/).
- Unit tests mock the page, so they prove bookkeeping. If a browser is what decides whether your change works, add a `*.integration.test.ts` next to the module; it runs headless against real Chromium with `pnpm test:integration`.
- HumanJS is deterministic given a `seed`, and `{ speed: 'instant' }` bypasses humanization — use both so tests are stable and fast:

  ```ts
  const human = await createHuman(page, {
    speed: process.env.CI ? 'instant' : 'human',
    seed: test.info().title,
  });
  ```

## Opening a pull request

1. Branch off `main` (`feat/...`, `fix/...`, `chore/...`).
2. Make your change, add tests, and add a changeset if a published package changed.
3. Make sure the gate above is green.
4. Open the PR and fill out the template. Link any related issue (`Closes #123`).

What to expect if this is your first pull request here:

- **The checks wait for a maintainer.** GitHub does not run workflows from a new contributor's fork until someone approves them. Nothing is wrong with your branch.
- **The Vercel check fails on forks**, because a preview of the landing needs access a fork does not have. Ignore it.

A maintainer will review. Thanks for contributing! 💛
