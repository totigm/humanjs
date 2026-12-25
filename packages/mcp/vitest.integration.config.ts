import { defineConfig } from 'vitest/config';

/**
 * Integration test config: only the `*.integration.test.ts` files, which
 * launch a real browser. Loaded via `pnpm test:integration`.
 */
export default defineConfig({
  test: {
    include: ['**/*.integration.test.ts'],
    // Sized for a real browser, and on a cold machine a real first launch.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
