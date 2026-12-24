import { defaultExclude, defineConfig } from 'vitest/config';

/**
 * Default test config: the fast tests, with no browser.
 *
 * Integration tests (`*.integration.test.ts`) drive the server over the MCP
 * protocol against a real Chromium. They live next to the code but run with
 * `pnpm test:integration`, which loads `vitest.integration.config.ts`.
 */
export default defineConfig({
  test: {
    exclude: [...defaultExclude, '**/*.integration.test.ts'],
  },
});
