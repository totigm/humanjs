import { defineConfig } from 'tsdown';
import pkg from './package.json' with { type: 'json' };

export default defineConfig({
  entry: ['src/index.ts'],
  format: 'esm',
  dts: false,
  sourcemap: true,
  // `.js` and `.cjs`, the names the manifests point at.
  fixedExtension: false,
  // The bin entry (`humanjs-mcp`) needs a shebang so it can be invoked
  // directly by MCP clients via `npx @humanjs/mcp`.
  banner: { js: '#!/usr/bin/env node' },
  // The version a client logs for this server, and the one a bug report
  // quotes. Baked in at build time so it cannot drift from the package.
  define: { __MCP_VERSION__: JSON.stringify(pkg.version) },
});
