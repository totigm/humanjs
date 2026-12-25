import { defineConfig } from 'tsdown';
import pkg from './package.json' with { type: 'json' };

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  // `.js` and `.cjs`, the names the manifests point at.
  fixedExtension: false,
  // `VERSION` is public API, so it comes from the manifest and not from a
  // constant somebody has to remember. scripts/smoke-packed.ts compares the two
  // in the packed package.
  define: { __CORE_VERSION__: JSON.stringify(pkg.version) },
});
