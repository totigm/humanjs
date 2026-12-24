import { defineConfig } from 'vitest/config';

/**
 * Integration test config — runs only the `*.integration.test.ts` files,
 * which spawn the built `humanjs` command headless against a local page.
 * Loaded via `pnpm test:integration`, which builds the package first.
 */
export default defineConfig({
  test: {
    include: ['**/*.integration.test.ts'],
    // Each test is a process that opens a browser, and `compare` opens two
    // and encodes a video after them.
    testTimeout: 120_000,
    hookTimeout: 60_000,
    // `expect.poll` gives up after a second by default, and a busy machine needs more.
    expect: { poll: { timeout: 10_000 } },
  },
});
