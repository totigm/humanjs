# @humanjs/web

The humanjs.dev landing page. Next.js 16 + Tailwind v4 + bespoke components.

[`docs/LANDING_PLAN.md`](../../docs/LANDING_PLAN.md) is the original plan, kept for the reasoning behind the design.

## Develop

```bash
# From repo root
pnpm --filter @humanjs/web dev

# Or with turbo (also builds workspace deps)
pnpm dev
```

Visit http://localhost:3000.

## Build

```bash
pnpm --filter @humanjs/web build
pnpm --filter @humanjs/web start
```

## Deploy

Vercel project pointing at the `apps/web` directory. The repo's root `pnpm-workspace.yaml` and `turbo.json` are detected automatically.
