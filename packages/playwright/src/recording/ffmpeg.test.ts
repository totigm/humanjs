import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const NAME = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';

describe('resolveFfmpeg', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'humanjs-ffmpeg-test-'));
    // The machine running this may well have an ffmpeg of its own.
    vi.stubEnv('FFMPEG_PATH', '');
    vi.stubEnv('PATH', join(dir, 'empty'));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.doUnmock('ffmpeg-static');
    vi.resetModules();
    await rm(dir, { recursive: true, force: true });
  });

  /** Puts a file named ffmpeg in its own folder under the test's directory. */
  async function fakeFfmpeg(folder: string): Promise<string> {
    await mkdir(join(dir, folder), { recursive: true });
    const path = join(dir, folder, NAME);
    await writeFile(path, '');
    await chmod(path, 0o755);
    return path;
  }

  /** `resolveFfmpeg` as it behaves with this answer from `ffmpeg-static`. */
  async function resolveWith(bundled: 'not installed' | string | null): Promise<string> {
    vi.doMock('ffmpeg-static', () => {
      if (bundled === 'not installed') throw new Error('Cannot find package');
      return { default: bundled };
    });
    const { resolveFfmpeg } = await import('./ffmpeg');
    return resolveFfmpeg();
  }

  it('prefers FFMPEG_PATH, then ffmpeg-static, then the PATH', async () => {
    const chosen = await fakeFfmpeg('chosen');
    const bundled = await fakeFfmpeg('bundled');
    const system = await fakeFfmpeg('system');
    vi.stubEnv('PATH', [join(dir, 'empty'), join(dir, 'system')].join(delimiter));

    vi.stubEnv('FFMPEG_PATH', chosen);
    expect(await resolveWith(bundled)).toBe(chosen);
    vi.stubEnv('FFMPEG_PATH', '');
    expect(await resolveWith(bundled)).toBe(bundled);
    vi.resetModules();
    expect(await resolveWith('not installed')).toBe(system);
  });

  it('does not take the word of ffmpeg-static when its download never ran', async () => {
    await fakeFfmpeg('system');
    vi.stubEnv('PATH', join(dir, 'system'));
    expect(await resolveWith(join(dir, 'never-downloaded'))).toBe(join(dir, 'system', NAME));
  });

  it('refuses an FFMPEG_PATH that points at nothing instead of using another binary', async () => {
    const bundled = await fakeFfmpeg('bundled');
    vi.stubEnv('FFMPEG_PATH', join(dir, 'typo'));
    await expect(resolveWith(bundled)).rejects.toThrowError(/FFMPEG_PATH is set to .*typo/);
  });

  it('ignores a folder on the PATH that happens to be called ffmpeg', async () => {
    await mkdir(join(dir, 'tools', NAME), { recursive: true });
    vi.stubEnv('PATH', join(dir, 'tools'));
    await expect(resolveWith('not installed')).rejects.toThrowError(/none was found/);
  });

  describe('when there is none, the message', () => {
    const rejection = async (bundled: 'not installed' | string | null): Promise<string> =>
      resolveWith(bundled).then(
        () => 'resolved',
        (error: Error) => error.message,
      );

    it('says to allow the install script when that is all that is missing', async () => {
      const message = await rejection(join(dir, 'never-downloaded'));
      expect(message).toContain('its install script did not run');
      expect(message).toContain('pnpm approve-builds');
    });

    it('says to install ffmpeg-static when it is not there', async () => {
      const message = await rejection('not installed');
      expect(message).toContain('npm install ffmpeg-static');
      expect(message).toContain('pnpm approve-builds');
    });

    it('does not suggest ffmpeg-static where it has no build', async () => {
      const message = await rejection(null);
      expect(message).toContain(`no binary for ${process.platform}-${process.arch}`);
      expect(message).not.toContain('npm install');
    });

    it('always offers the two that need no package', async () => {
      for (const bundled of [join(dir, 'never-downloaded'), 'not installed', null]) {
        vi.resetModules();
        const message = await rejection(bundled);
        expect(message).toContain('on the PATH');
        expect(message).toContain('FFMPEG_PATH');
      }
    });
  });
});
