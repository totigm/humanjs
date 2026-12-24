import { defineConfig } from 'vitest/config';

/**
 * Integration tests: the built page, served by `next start`. Loaded via
 * `pnpm test:integration`, which builds first.
 */
export default defineConfig({
  test: {
    include: ['test/**/*.integration.test.ts'],
    globalSetup: ['test/serve.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // `expect.poll` gives up after a second by default, and a busy machine needs more.
    expect: { poll: { timeout: 10_000 } },
  },
});
