import { defineConfig } from 'tsup';
import { recorderBundle } from './src/recorder-bundle';

export default defineConfig([
  // The CLI / Node entry. The bin (`humanjs-generator`) needs a shebang so it
  // can be invoked directly via `npx @humanjs/generator <url>`.
  {
    entry: ['src/index.ts'],
    format: ['esm', 'cjs'],
    dts: true,
    clean: true,
    sourcemap: true,
    treeshake: true,
    splitting: false,
    banner: { js: '#!/usr/bin/env node' },
  },
  // `clean: false` there, so it isn't wiped by the entry above, which runs first.
  recorderBundle,
]);
