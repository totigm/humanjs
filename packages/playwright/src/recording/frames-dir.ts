import { rmSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Where captured frames live, and how they are guaranteed to go away.
 *
 * A minute of recording is hundreds of megabytes, so leaving a directory
 * behind matters. Three things remove one, each covering what the previous
 * one cannot:
 *
 *   - whoever owns the frames, when it is done with them;
 *   - an exit handler, for a script that ends without disposing;
 *   - the next capture on this machine, for a process that was killed. Ctrl-C
 *     ends a process without running exit handlers, and taking over the
 *     host's signals to fix that is not a library's business.
 */

const PREFIX = 'humanjs-capture-';

/**
 * Which machine a directory belongs to. A process id only means something
 * where it was handed out: containers that share a temp directory do not see
 * each other's processes, and would take a capture still running next door
 * for an abandoned one.
 */
const machine = (): string => hostname().replace(/[^\w.]+/g, '_');

/** Directories this process has created and not removed yet. */
const live = new Set<string>();
let exitHandlerInstalled = false;

function removeOnExit(dir: string): void {
  live.add(dir);
  if (exitHandlerInstalled) return;
  exitHandlerInstalled = true;
  process.on('exit', () => {
    for (const each of live) {
      try {
        // Sync, because nothing asynchronous runs any more at this point.
        rmSync(each, { recursive: true, force: true });
      } catch {
        // Nothing left to do about it here; the next capture tries again.
      }
    }
  });
}

/** Creates a directory for one capture, already registered for removal. */
export async function createFramesDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `${PREFIX}${machine()}-${process.pid}-`));
  removeOnExit(dir);
  return dir;
}

/** Deletes a capture's directory. If that fails, the exit handler still has it. */
export async function removeFramesDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
  live.delete(dir);
}

/** The process that created a directory, or null if this machine cannot tell. */
function ownerOf(name: string): number | null {
  const prefix = `${PREFIX}${machine()}-`;
  if (!name.startsWith(prefix)) return null;
  const pid = /^(\d+)-[^-]+$/.exec(name.slice(prefix.length))?.[1];
  return pid === undefined ? null : Number(pid);
}

function isRunning(pid: number): boolean {
  try {
    // Signal 0 is only the check: nothing is sent.
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Anything but "no such process" means there is one we may not touch.
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/**
 * Deletes the directories of captures whose process is gone. Never rejects:
 * it is housekeeping, and no reason for a recording to fail.
 */
export async function sweepAbandonedFrames(): Promise<void> {
  const root = tmpdir();
  const names = await readdir(root).catch(() => []);
  await Promise.all(
    names.map(async (name) => {
      const pid = ownerOf(name);
      if (pid === null || isRunning(pid)) return;
      await rm(join(root, name), { recursive: true, force: true }).catch(() => undefined);
    }),
  );
}
