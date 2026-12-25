/**
 * Harness for `frames-dir.integration.test.ts`, which runs it as a process of
 * its own. NOT a test file itself.
 *
 * Starts capturing, reports where the frames are going, and then ends in the
 * way its argument says without ever stopping the capture:
 *
 *   exit   process.exit(), as a script that ends or throws would
 *   hang   carries on until the parent kills it, as Ctrl-C would
 */

import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { startCapture } from './capture';

let shots = 0;
const page = {
  screenshot: async () => Buffer.from(String(shots++)),
  isClosed: () => false,
  viewportSize: () => ({ width: 800, height: 600 }),
  on: () => undefined,
} as unknown as Page;

await startCapture(page, { fps: 60 });

const dir = (await readdir(tmpdir())).find((name) => name.includes(`-${process.pid}-`));
if (dir === undefined) throw new Error('the capture created no directory of its own');
// Something on disk, so that there is something to clean up.
while ((await readdir(join(tmpdir(), dir))).length === 0) {
  await new Promise((resolve) => setTimeout(resolve, 5));
}

process.stdout.write(`${join(tmpdir(), dir)}\n`, () => {
  if (process.argv[2] === 'exit') process.exit(0);
});
