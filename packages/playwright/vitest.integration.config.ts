import { defineConfig } from 'vitest/config';

/**
 * Integration test config — runs only the `*.integration.test.ts` files
 * that launch a real browser. Loaded via `pnpm test:integration`.
 * Default `pnpm test` uses `vitest.config.ts` which excludes these.
 */
export default defineConfig({
  test: {
    include: ['**/*.integration.test.ts'],
    // A real browser, and on a cold machine a real first launch: the unit
    // defaults (5s per test, 10s per hook) are sized for mocks, and time out
    // here before chromium has finished starting.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // `expect.poll` gives up after a second by default, and a busy machine needs more.
    expect: { poll: { timeout: 10_000 } },
  },
});
