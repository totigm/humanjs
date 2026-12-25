/**
 * Harness for `lifecycle.integration.test.ts`, which runs it as a script of its
 * own. NOT a test file itself.
 *
 * Records in the browser of a temporary home folder, the one at the address it
 * is given or else the one it finds, prints the user agent it recorded in, and
 * then has to end by itself: anything that is still connected keeps it running.
 */

import { homedir } from 'node:os';
import { record } from './index';

const [home, output, cdpUrl] = process.argv.slice(2);
// Without this it would look for the browser of whoever runs it.
if (homedir() !== home) throw new Error('Pass a temporary home folder, also as HOME.');

await record(
  { ...(cdpUrl ? { cdpUrl } : { myBrowser: true }), output, speed: 'instant' },
  async (human, page) => {
    await page.setContent('<button id="b">Ours</button>');
    await human.click('#b');
    console.log(await page.evaluate(() => navigator.userAgent));
  },
);
