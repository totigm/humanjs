import { defineConfig, type Rolldown, type UserConfig } from 'tsdown';

/**
 * Two entries: `index`, and `test` for the `@humanjs/playwright/test` fixture.
 *
 * `test` imports the package's own index instead of sharing a chunk with it.
 * Someone who uses both in one test gets a single copy of the library, and
 * `index.d.ts` holds the whole public API in one readable file, which is what
 * scripts/api-report.ts reports on.
 */
const shared: UserConfig = {
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  // `.js` and `.cjs`, the names the manifests point at.
  fixedExtension: false,
};

const indexStaysOutside = (format: string): Rolldown.Plugin => ({
  name: 'index-stays-outside',
  resolveId: (id) =>
    id === '../index'
      ? { id: format === 'cjs' ? './index.cjs' : './index.js', external: true }
      : null,
});

export default defineConfig([
  { ...shared, entry: { index: 'src/index.ts' } },
  {
    ...shared,
    entry: { test: 'src/test/index.ts' },
    // The build above cleans the folder.
    clean: false,
    // Not under `plugins`: tsdown leaves those out when it builds the
    // declarations for `require`, and they would carry a copy of the library's
    // types that TypeScript does not accept in place of the original.
    inputOptions: (options, format) => ({
      ...options,
      plugins: [indexStaysOutside(format), options.plugins],
    }),
  },
]);
