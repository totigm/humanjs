import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** A process that has something to undo, and then waits. */
const PROGRAM = `
import { writeFileSync } from 'node:fs';
import { exitOnSignals, onEarlyExit } from ${JSON.stringify(new URL('./exit.ts', import.meta.url).href)};
const order = [];
exitOnSignals();
onEarlyExit(() => writeFileSync('undone', order.join()));
onEarlyExit(() => order.push('latest first'));
onEarlyExit(() => writeFileSync('not needed', ''))();
console.log('ready');
setInterval(() => {}, 1000);
`;

// Windows ends a process without telling it.
describe.skipIf(process.platform === 'win32')('a signal', () => {
  let cwd: string;

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'humanjs-exit-'));
    await writeFile(join(cwd, 'program.mjs'), PROGRAM);
  });

  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  it.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
    ['SIGHUP', 129],
  ] as const)('%s undoes what is pending and exits %i, without a word', async (signal, code) => {
    const child = spawn(process.execPath, ['program.mjs'], { cwd });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    await once(child.stdout, 'data');
    child.kill(signal);

    expect(await once(child, 'exit')).toEqual([code, null]);
    expect(stderr).toBe('');
    expect(await readFile(join(cwd, 'undone'), 'utf8')).toBe('latest first');
    await expect(access(join(cwd, 'not needed'))).rejects.toThrow();
  });
});
