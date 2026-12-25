import { defineConfig } from 'tsdown';
import pkg from './package.json' with { type: 'json' };

export default defineConfig({
  entry: ['src/index.ts'],
  format: 'esm',
  dts: false,
  sourcemap: true,
  // `.js` and `.cjs`, the names the manifests point at.
  fixedExtension: false,
  // The bin entry needs a shebang so `humanjs` is directly executable.
  banner: { js: '#!/usr/bin/env node' },
  // Bake the real version in at build time. Reading package.json at
  // runtime would mean resolving a path out of dist/; a CLI that
  // misreports its own version is a support ticket waiting to happen.
  define: { __CLI_VERSION__: JSON.stringify(pkg.version) },
});
