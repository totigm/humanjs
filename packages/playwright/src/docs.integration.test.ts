import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from '@typescript/typescript6';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHuman } from './index';

/**
 * Runs the first example of the README and of the agent skill, as printed,
 * against a sign-in page. If they stop working here, they stopped working for
 * whoever copies them.
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');

const SIGN_IN_PAGE = `<!doctype html>
  <form onsubmit="event.preventDefault(); document.querySelector('h1').hidden = false">
    <label>Email <input type="email"></label>
    <label>Password <input type="password"></label>
    <label><input type="checkbox"> Remember me</label>
    <button>Sign in</button>
  </form>
  <h1 hidden>Welcome back</h1>`;

/** The first `ts` block under `heading`, with its import lines dropped. */
function example(path: string, heading: string): string {
  const text = readFileSync(join(ROOT, path), 'utf8');
  const section = text.slice(text.indexOf(`\n${heading}\n`));
  const block = /```ts\n([\s\S]*?)```/.exec(section)?.[1];
  if (!block) throw new Error(`no example under "${heading}" in ${path}`);
  return block.replace(/^import .*$/gm, '').replace("speed: 'human'", "speed: 'fast'");
}

describe('documented quick starts (integration)', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    await browser?.close();
  });

  for (const [path, heading, reachesWelcome] of [
    ['README.md', '## Quick start', true],
    ['packages/skill/templates/skill-body.md', '## Setup', true],
  ] as const) {
    it(`works as printed (${path})`, async () => {
      const context = await browser.newContext();
      try {
        await context.route('https://your-app.com/**', (route) =>
          route.fulfill({ contentType: 'text/html', body: SIGN_IN_PAGE }),
        );
        const page = await context.newPage();
        page.setDefaultTimeout(5000);

        const js = ts.transpile(example(path, heading), { target: ts.ScriptTarget.ESNext });
        const run = new Function(
          'chromium',
          'createHuman',
          'process',
          `return (async () => { ${js} })()`,
        );
        const launcher = { launch: async () => ({ newPage: async () => page }) };
        await run(launcher, createHuman, { env: { PW: 'secret' } });

        expect(await page.locator('h1').isVisible()).toBe(reachesWelcome);
      } finally {
        await context.close();
      }
    });
  }
});
