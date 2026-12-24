/**
 * Harness for `my-browser.integration.test.ts`, which runs it as a process of
 * its own. NOT a test file itself.
 *
 * Connects to the Chromium of a temporary home folder, prints what it is told
 * and how it fails, and then has to end by itself: anything that still waits
 * keeps it running.
 */

import { homedir } from 'node:os';
import { connectToMyBrowser } from './index';

// Without this it would look for the browser of whoever runs it.
if (homedir() !== process.argv[2]) throw new Error('Pass a temporary home folder, also as HOME.');

const say = (line: string) => console.log(line);
await connectToMyBrowser({ browser: 'chromium', onWaiting: say }).catch((error: Error) =>
  say(error.message),
);
