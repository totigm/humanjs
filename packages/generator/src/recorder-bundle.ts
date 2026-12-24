import type { UserConfig } from 'tsdown';

/**
 * How the in-page recorder is bundled: a single IIFE the CLI reads at runtime
 * and injects via `addInitScript`. Built browser-side (no Node shims, minified).
 *
 * Kept apart from `tsdown.config.ts` so the browser tests inject the same bundle
 * the package ships.
 */
export const recorderBundle: UserConfig = {
  entry: { injected: 'src/injected/injected-entry.ts' },
  format: 'iife',
  platform: 'browser',
  dts: false,
  clean: false,
  minify: true,
  // `injected.js`, without the format in the name.
  outputOptions: { entryFileNames: '[name].js' },
};
