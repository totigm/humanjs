import { defineConfig } from 'tsup';
import pkg from './package.json' with { type: 'json' };

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  sourcemap: true,
  treeshake: true,
  splitting: false,
  // `VERSION` is public API, so it comes from the manifest and not from a
  // constant somebody has to remember. scripts/smoke-packed.ts compares the two
  // in the packed package.
  define: { __CORE_VERSION__: JSON.stringify(pkg.version) },
});
