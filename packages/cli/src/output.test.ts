import { chmod, link, mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UsageError } from './args';
import { prepareFile, prepareFolder } from './output';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'humanjs-output-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** The usage error that `work` ends in. */
async function refusal(work: Promise<void>): Promise<string> {
  const error = await work.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(UsageError);
  return (error as UsageError).message;
}

describe('prepareFile', () => {
  it('creates the folder and leaves the file to whoever writes it', async () => {
    const path = join(dir, 'a', 'b', 'tour.gif');
    await prepareFile(path);
    expect((await stat(join(dir, 'a', 'b'))).isDirectory()).toBe(true);
    await expect(stat(path)).rejects.toThrow();
  });

  it('accepts a file that is there already, which is recorded over', async () => {
    const path = join(dir, 'tour.gif');
    await writeFile(path, 'the last one');
    await prepareFile(path, join(dir, 'flow.ts'));
  });

  it('refuses a folder, and a path through a file', async () => {
    await mkdir(join(dir, 'tour.gif'));
    expect(await refusal(prepareFile(join(dir, 'tour.gif')))).toContain('it is a folder');
    await writeFile(join(dir, 'notes'), '');
    expect(await refusal(prepareFile(join(dir, 'notes', 'tour.gif')))).toContain('not a folder');
  });

  it.each(['.gif', '.spec.ts', '.MP4'])('refuses %s, which is no name', async (name) => {
    expect(await refusal(prepareFile(join(dir, name)))).toContain('only an extension');
  });

  it('refuses the file the command reads, whatever it is called', async () => {
    const flow = join(dir, 'flow.ts');
    await writeFile(flow, 'export default () => {};');
    await symlink(flow, join(dir, 'symlink.ts'));
    await link(flow, join(dir, 'link.ts'));
    for (const name of ['flow.ts', 'symlink.ts', 'link.ts']) {
      const message = await refusal(prepareFile(join(dir, name), flow));
      expect(message).toContain('would replace the file this command reads');
    }
  });
});

// Root can write anywhere, and Windows has other permissions.
describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'without permission',
  () => {
    it('says so, for a folder and for a file', async () => {
      await writeFile(join(dir, 'tour.gif'), '', { mode: 0o444 });
      expect(await refusal(prepareFile(join(dir, 'tour.gif')))).toContain('no permission');

      await mkdir(join(dir, 'shots'), { mode: 0o555 });
      expect(await refusal(prepareFolder(join(dir, 'shots')))).toContain('no permission');
      expect(await refusal(prepareFolder(join(dir, 'shots', 'mobile')))).toContain('no permission');
      await chmod(join(dir, 'shots'), 0o755);
    });
  },
);
