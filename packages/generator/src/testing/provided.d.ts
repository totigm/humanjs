import 'vitest';

/** What `build-assets.ts` builds for the browser tests to load. */
declare module 'vitest' {
  export interface ProvidedContext {
    /** Path of the bundled in-page recorder. */
    recorderPath: string;
    /** Path of a bundle that puts the selector inference on `window.selectors`. */
    selectorsPath: string;
    /** Directory of the built dashboard. */
    dashboardDir: string;
  }
}
