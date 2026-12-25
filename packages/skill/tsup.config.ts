import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  clean: true,
  sourcemap: true,
  treeshake: true,
  splitting: false,
  // Bundled, so that the installer is self-contained and `npx` downloads
  // nothing but this package.
  noExternal: ['@clack/prompts'],
  // The bin entry (`humanjs-skill`) needs a shebang so `npx @humanjs/skill`
  // can execute it directly.
  banner: { js: '#!/usr/bin/env node' },
});
