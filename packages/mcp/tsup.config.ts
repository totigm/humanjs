import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  sourcemap: true,
  treeshake: true,
  splitting: false,
  // `camoufox` is an optionalDependency loaded on demand via import().
  // tsup auto-externalizes dependencies/peerDependencies but not optional
  // ones, so without this it tries to bundle camoufox and its native
  // `.node` addons (impit) and the build fails.
  external: ['camoufox'],
  // The bin entry (`humanjs-mcp`) needs a shebang so it can be invoked
  // directly by MCP clients via `npx @humanjs/mcp`. tsup prepends this
  // to the entry output without affecting the importable surface.
  banner: { js: '#!/usr/bin/env node' },
});
