import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  // `.js` and `.cjs`, the names the manifests point at.
  fixedExtension: false,
});
