import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts'],
  format: 'esm',
  dts: false,
  sourcemap: true,
  // `.js` and `.cjs`, the names the manifests point at.
  fixedExtension: false,
  // Bundled, so that the installer is self-contained and `npx` downloads
  // nothing but this package.
  deps: { alwaysBundle: ['@clack/prompts'] },
  // The bin entry (`humanjs-skill`) needs a shebang so `npx @humanjs/skill`
  // can execute it directly.
  banner: { js: '#!/usr/bin/env node' },
});
