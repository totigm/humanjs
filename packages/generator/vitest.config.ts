import { defaultExclude, defineConfig } from 'vitest/config';

// Separate from vite.config.ts (which sets `root: 'dashboard'` for the SPA
// build) so vitest runs from the package root and finds the src tests rather
// than scanning the dashboard app.
//
// `*.integration.test.ts` files launch a real Chromium and run through
// `pnpm test:integration` (vitest.integration.config.ts) instead.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: [...defaultExclude, '**/*.integration.test.ts'],
  },
});
