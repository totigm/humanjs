import { defaultExclude, defineConfig } from 'vitest/config';

/**
 * Default test config — fast unit tests only. The `*.integration.test.ts`
 * files run the built command against a real browser; use
 * `pnpm test:integration` for those (see `vitest.integration.config.ts`).
 */
export default defineConfig({
  test: {
    exclude: [...defaultExclude, '**/*.integration.test.ts'],
  },
});
