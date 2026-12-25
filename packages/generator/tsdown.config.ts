import { defineConfig } from 'tsdown';
import { recorderBundle } from './src/recorder-bundle.ts';

export default defineConfig([
  // The CLI / Node entry. The bin (`humanjs-generator`) needs a shebang so it
  // can be invoked directly via `npx @humanjs/generator <url>`.
  {
    entry: ['src/index.ts'],
    format: 'esm',
    dts: false,
    sourcemap: true,
    // `.js`, the name the manifest points at.
    fixedExtension: false,
    banner: { js: '#!/usr/bin/env node' },
  },
  // `clean: false` there, so it isn't wiped by the entry above.
  recorderBundle,
]);
