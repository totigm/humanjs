import core from '@humanjs/core/package.json';
import playwright from '@humanjs/playwright/package.json';

/**
 * The versions the page shows, read from the packages it is built with. The
 * release pull request bumps those, so the deploy that follows it is already
 * right. Import this from server components only: it reads whole manifests.
 */

/** `v0.12`: the package people install. */
export const PLAYWRIGHT_VERSION = `v${playwright.version.split('.').slice(0, 2).join('.')}`;

/** `0.8.0` */
export const CORE_VERSION = core.version;
