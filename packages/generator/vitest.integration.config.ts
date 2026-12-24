import { defineConfig } from 'vitest/config';

/**
 * Integration test config — runs only the `*.integration.test.ts` files, which
 * drive a real Chromium. Loaded via `pnpm test:integration`.
 *
 * The recorder and the dashboard run inside a page, so what these tests load
 * has to be the bundles that ship. The global setup builds them from the
 * current source.
 */
export default defineConfig({
  test: {
    include: ['src/**/*.integration.test.ts'],
    globalSetup: ['src/testing/build-assets.ts'],
    testTimeout: 30_000,
  },
});
