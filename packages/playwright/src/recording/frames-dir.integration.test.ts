import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFramesDir, removeFramesDir, sweepAbandonedFrames } from './frames-dir';

const HARNESS = join(dirname(fileURLToPath(import.meta.url)), 'unfinished-capture.subprocess.ts');

/**
 * What is left on disk after a process that was in the middle of recording is
 * gone. Only a real process can end the way these need, so each test spawns
 * one, in a temp directory of its own.
 */
describe('frames of a capture that never finished', { timeout: 60_000 }, () => {
  let temp: string;

  beforeEach(async () => {
    temp = await mkdtemp(join(tmpdir(), 'humanjs-frames-dir-test-'));
    for (const name of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(name, temp);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(temp, { recursive: true, force: true });
  });

  /** Starts a process that is capturing, and says where its frames are. */
  async function capturingProcess(
    ending: 'exit' | 'hang',
  ): Promise<{ child: ChildProcess; dir: string; ended: Promise<void> }> {
    const child = spawn(process.execPath, ['--import', 'tsx', HARNESS, ending], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const ended = new Promise<void>((resolve) => child.on('close', () => resolve()));
    const dir = await new Promise<string>((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString();
        if (stdout.includes('\n')) resolve(stdout.trim());
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      child.on('error', reject);
      void ended.then(() => reject(new Error(`the harness ended early:\n${stderr}`)));
    });
    return { child, dir, ended };
  }

  it('are deleted when the process exits', async () => {
    const { dir, ended } = await capturingProcess('exit');
    await ended;
    expect(dir.startsWith(temp)).toBe(true);
    expect(existsSync(dir)).toBe(false);
  });

  it('are deleted by the next capture when the process was killed', async () => {
    const { child, dir, ended } = await capturingProcess('hang');

    // Still running: whatever else happens, its frames are not ours to touch.
    await sweepAbandonedFrames();
    expect(existsSync(dir)).toBe(true);

    child.kill('SIGKILL');
    await ended;
    expect(existsSync(dir)).toBe(true);

    await sweepAbandonedFrames();
    expect(existsSync(dir)).toBe(false);
  });

  it('are left alone when they are ours, or when their owner is unknown', async () => {
    const ours = await createFramesDir();
    // From a version that did not write the owner down, and from a machine
    // sharing this temp directory whose processes cannot be seen from here.
    const unknown = await mkdtemp(join(temp, 'humanjs-capture-'));
    const elsewhere = await mkdtemp(join(temp, 'humanjs-capture-another.host-1-'));

    await sweepAbandonedFrames();
    for (const dir of [ours, unknown, elsewhere]) expect(existsSync(dir)).toBe(true);

    await removeFramesDir(ours);
    expect(existsSync(ours)).toBe(false);
  });
});
