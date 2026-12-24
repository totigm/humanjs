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
    // Starting a browser takes seconds on a busy machine.
    hookTimeout: 60_000,
    testTimeout: 60_000,
    // `expect.poll` gives up after a second by default, and a busy machine needs more.
    expect: { poll: { timeout: 10_000 } },
  },
});
