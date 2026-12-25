import type { Options } from 'tsup';

/**
 * How the in-page recorder is bundled: a single IIFE the CLI reads at runtime
 * and injects via `addInitScript`. Built browser-side (no Node shims, minified).
 *
 * Kept apart from `tsup.config.ts` so the browser tests inject the same bundle
 * the package ships.
 */
export const recorderBundle: Options = {
  entry: { injected: 'src/injected/injected-entry.ts' },
  format: ['iife'],
  platform: 'browser',
  dts: false,
  clean: false,
  sourcemap: false,
  treeshake: true,
  minify: true,
  outExtension: () => ({ js: '.js' }),
};
