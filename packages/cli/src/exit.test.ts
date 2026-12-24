import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const EXIT = JSON.stringify(new URL('./exit.ts', import.meta.url).href);

/** A process that has something to undo, and then waits. */
const PROGRAM = `
import { writeFileSync } from 'node:fs';
import { exitOnSignals, onEarlyExit } from ${EXIT};
const order = [];
exitOnSignals();
onEarlyExit(() => writeFileSync('undone', order.join()));
onEarlyExit(() => order.push('latest first'));
onEarlyExit(() => writeFileSync('not needed', ''))();
console.log('ready');
setInterval(() => {}, 1000);
`;

/** One that has something to close first, which takes as many milliseconds as it is told. */
const CLOSING_PROGRAM = `
import { closeBeforeExit, exitOnSignals, onEarlyExit, untilExit } from ${EXIT};
const [takes, forgets] = process.argv.slice(2);
exitOnSignals();
onEarlyExit(() => console.log('undone'));
let stop = () => {};
const forget = closeBeforeExit(async () => {
  stop();
  await new Promise((resolve) => setTimeout(resolve, Number(takes)));
  console.log('closed');
});
if (forgets) forget();
console.log('ready');
// What was going on breaks when that is closed, and there is nobody to tell.
await new Promise((resolve) => { stop = resolve; setInterval(() => {}, 1000); });
await untilExit();
console.log('not reached');
`;

// Windows ends a process without telling it.
describe.skipIf(process.platform === 'win32')('a signal', () => {
  let cwd: string;

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'humanjs-exit-'));
    await writeFile(join(cwd, 'program.mjs'), PROGRAM);
    await writeFile(join(cwd, 'closing.mjs'), CLOSING_PROGRAM);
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

  describe('with something to close first', () => {
    /** Sends each signal that many milliseconds after the one before. */
    async function interrupt(
      args: readonly string[],
      signals: readonly (readonly [NodeJS.Signals, number])[],
    ) {
      const child = spawn(process.execPath, ['closing.mjs', ...args], { cwd });
      let output = '';
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString();
      });
      const ended = once(child, 'close');
      await once(child.stdout, 'data');
      const start = performance.now();
      for (const [signal, after] of signals) {
        await sleep(after);
        child.kill(signal);
      }
      const [code] = await ended;
      return { code, output, seconds: (performance.now() - start) / 1000 };
    }

    it.each([
      ['SIGINT', 130],
      ['SIGTERM', 143],
      ['SIGHUP', 129],
    ] as const)('%s waits for it, and still undoes the rest and exits %i', async (signal, code) => {
      const run = await interrupt(['300'], [[signal, 0]]);
      expect(run).toMatchObject({ code, output: 'ready\nclosed\nundone\n' });
    });

    it('takes a Ctrl-C that arrives twice for one, as it does through npx', async () => {
      const twice = [
        ['SIGINT', 0],
        ['SIGINT', 50],
      ] as const;
      const run = await interrupt(['300'], twice);
      expect(run).toMatchObject({ code: 130, output: 'ready\nclosed\nundone\n' });
    });

    it('leaves without it at the second Ctrl-C', async () => {
      const twice = [
        ['SIGINT', 0],
        ['SIGINT', 800],
      ] as const;
      const run = await interrupt(['60000'], twice);
      expect(run).toMatchObject({ code: 130, output: 'ready\nundone\n' });
      expect(run.seconds).toBeLessThan(1.9);
    });

    it('leaves without it after two seconds', async () => {
      const run = await interrupt(['60000'], [['SIGINT', 0]]);
      expect(run).toMatchObject({ code: 130, output: 'ready\nundone\n' });
      expect(run.seconds).toBeGreaterThan(1.9);
      expect(run.seconds).toBeLessThan(10);
    });

    it('leaves at once when that is closed already', async () => {
      const run = await interrupt(['60000', 'forget'], [['SIGINT', 0]]);
      expect(run).toMatchObject({ code: 130, output: 'ready\nundone\n' });
      expect(run.seconds).toBeLessThan(1.9);
    });
  });
});
