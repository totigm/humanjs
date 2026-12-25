/**
 * Launching with a missing browser: the common first-run failure, because
 * the Chromium binary cannot ship through npm.
 */

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/**
 * Runs a browser-launch thunk, auto-installing Chromium once and retrying
 * if the binary is missing. Honors `HUMANJS_AUTO_INSTALL=false`. The user's own
 * browser is already there, so it doesn't go through here.
 */
export async function withBrowserInstall<T>(
  autoInstall: boolean,
  launch: () => Promise<T>,
): Promise<T> {
  try {
    return await launch();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/executable doesn't exist|playwright install/i.test(message)) throw error;

    if (!autoInstall) {
      throw new Error(
        "Chromium isn't installed and HUMANJS_AUTO_INSTALL is off. Run " +
          '`npx playwright install chromium` once, then retry.',
      );
    }

    await installChromium();
    try {
      return await launch();
    } catch (retryError) {
      const retryMessage = retryError instanceof Error ? retryError.message : String(retryError);
      throw new Error(
        'Auto-install of Chromium ran but the browser still failed to launch. ' +
          'Try `npx playwright install chromium` manually. ' +
          `(Original error: ${retryMessage})`,
      );
    }
  }
}

/**
 * Downloads the Chromium browser binary via Playwright's own CLI. Resolves
 * the CLI from the bundled `playwright` dependency (not a global `npx`, so
 * the version matches) and runs `<cli> install chromium`.
 *
 * Child stdout/stderr are both routed to *our* stderr (fd 2) — never stdout,
 * which is reserved for the MCP JSON-RPC stream and would be corrupted by
 * the installer's progress output.
 */
async function installChromium(): Promise<void> {
  process.stderr.write(
    '[humanjs-mcp] Chromium not found — installing once (~150MB, may take a minute)…\n',
  );
  const require = createRequire(import.meta.url);
  const pkgPath = require.resolve('playwright/package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { bin?: { playwright?: string } };
  const binRel = pkg.bin?.playwright;
  if (!binRel) {
    throw new Error("Could not locate Playwright's CLI to install Chromium.");
  }
  const cli = join(dirname(pkgPath), binRel);

  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'install', 'chromium'], {
      stdio: ['ignore', 2, 2],
    });
    // Without this a client that disconnects during the download leaves it
    // running on its own.
    const stop = () => child.kill();
    process.once('exit', stop);
    child.on('error', reject);
    child.on('exit', (code) => {
      process.off('exit', stop);
      if (code === 0) resolve();
      else reject(new Error(`playwright install exited with code ${code}.`));
    });
  });
  process.stderr.write('[humanjs-mcp] Chromium installed.\n');
}
