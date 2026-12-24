import {
  chmod,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  assertCanWrite,
  resolveImageType,
  resolveOutputPath,
  resolveRecordingFormat,
  resolveUploadPath,
  writeOutput,
} from './output';
import { temporaryFolder } from './testing';

let folder: string;

beforeEach(async () => {
  folder = await temporaryFolder();
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const NOT_PLAIN = ['../escape.png', '../../etc/passwd', 'sub/dir/x.png', '/abs/x.png', ''];
const DOTTED = ['.', '..', '.env', '.npmrc'];

describe('resolveOutputPath', () => {
  it('joins a plain name to the output dir', () => {
    expect(resolveOutputPath('/out/dir', 'shot.png')).toBe(join('/out/dir', 'shot.png'));
    expect(resolveOutputPath('/out/dir', 'demo v1.2.mp4')).toBe(join('/out/dir', 'demo v1.2.mp4'));
  });

  it.each(NOT_PLAIN)('rejects %j, which has path components', (name) => {
    expect(() => resolveOutputPath('/out/dir', name)).toThrow(/path components/i);
  });

  it.each(DOTTED)('rejects %j, which starts with a dot', (name) => {
    expect(() => resolveOutputPath('/out/dir', name)).toThrow(/start with a dot/i);
  });
});

describe('writeOutput', () => {
  const write = (text: string) => (path: string) => writeFile(path, text);

  it('creates the file, and its folder if needed', async () => {
    const path = join(folder, 'new', 'a.json');
    expect(await writeOutput(path, false, write('one'))).toBe(path);
    expect(await readFile(path, 'utf8')).toBe('one');
  });

  it('leaves an existing file alone unless told to replace it', async () => {
    const path = join(folder, 'package.json');
    await writeFile(path, 'mine');
    await expect(assertCanWrite(path, false)).rejects.toThrow(/already exists.*overwrite: true/);
    await expect(writeOutput(path, false, write('theirs'))).rejects.toThrow(/already exists/);
    expect(await readFile(path, 'utf8')).toBe('mine');

    await assertCanWrite(path, true);
    await writeOutput(path, true, write('theirs'));
    expect(await readFile(path, 'utf8')).toBe('theirs');
  });

  it('never writes through a symlink, dangling ones included', async () => {
    const elsewhere = join(folder, 'elsewhere.txt');
    const link = join(folder, 'shot.png');
    await symlink(elsewhere, link);
    await expect(assertCanWrite(link, false)).rejects.toThrow(/already exists/);
    await expect(writeOutput(link, false, write('x'))).rejects.toThrow(/already exists/);

    await writeFile(elsewhere, 'untouched');
    await writeOutput(link, true, write('x'));
    expect(await readFile(elsewhere, 'utf8')).toBe('untouched');
    expect(await realpath(link)).toBe(link);
  });

  it('leaves nothing behind, and nothing damaged, when producing the file fails', async () => {
    const path = join(folder, 'demo.mp4');
    await writeFile(path, 'the good one');
    await expect(
      writeOutput(path, true, async (staged) => {
        await writeFile(staged, 'half');
        throw new Error('encoder failed');
      }),
    ).rejects.toThrow('encoder failed');
    expect(await readFile(path, 'utf8')).toBe('the good one');
    expect(await readdir(folder)).toEqual(['demo.mp4']);
  });
});

describe('writeOutput, replacing a file', () => {
  it('keeps the old one until the new one is complete', async () => {
    const path = join(folder, 'demo.mp4');
    await writeFile(path, 'the good one');
    // Stands for any copy that fails: a full disk, a network folder that went away.
    const unreadable = async (staged: string) => {
      await writeFile(staged, 'new');
      await chmod(staged, 0o000);
    };
    await expect(writeOutput(path, true, unreadable)).rejects.toThrow();
    expect(await readFile(path, 'utf8')).toBe('the good one');
    expect(await readdir(folder)).toEqual(['demo.mp4']);
  });
});

describe('resolveUploadPath', () => {
  it('resolves a regular file in the upload dir', async () => {
    await writeFile(join(folder, 'photo.png'), 'x');
    expect(await resolveUploadPath(folder, 'photo.png')).toBe(join(folder, 'photo.png'));
  });

  it('explains how to set the folder when there is none', async () => {
    await expect(resolveUploadPath(null, 'photo.png')).rejects.toThrow(
      /HUMANJS_UPLOAD_DIR is not set/,
    );
  });

  it.each(NOT_PLAIN)('rejects %j, which has path components', async (name) => {
    await expect(resolveUploadPath(folder, name)).rejects.toThrow(/path components/i);
  });

  it.each(DOTTED)('rejects %j, which starts with a dot', async (name) => {
    await expect(resolveUploadPath(folder, name)).rejects.toThrow(/start with a dot/i);
  });

  it('says so when the file or the folder is not there', async () => {
    await expect(resolveUploadPath(folder, 'nope.png')).rejects.toThrow(/There is no "nope.png"/);
    await expect(resolveUploadPath(join(folder, 'gone'), 'a.png')).rejects.toThrow(
      /does not exist/,
    );
  });

  it('rejects a folder', async () => {
    await mkdir(join(folder, 'album'));
    await expect(resolveUploadPath(folder, 'album')).rejects.toThrow(/not a regular file/);
  });

  it('judges a symlink by where it leads', async () => {
    const uploads = join(folder, 'uploads');
    await mkdir(join(uploads, 'originals'), { recursive: true });
    await writeFile(join(folder, 'private.txt'), 'x');
    await writeFile(join(uploads, '.hidden'), 'x');
    await writeFile(join(uploads, 'originals', 'a.png'), 'x');
    await symlink(join(folder, 'private.txt'), join(uploads, 'outside.png'));
    await symlink(join(uploads, '.hidden'), join(uploads, 'hidden.png'));
    await symlink(join(uploads, 'originals', 'a.png'), join(uploads, 'inside.png'));

    await expect(resolveUploadPath(uploads, 'outside.png')).rejects.toThrow(/leads outside/);
    await expect(resolveUploadPath(uploads, 'hidden.png')).rejects.toThrow(/hidden file/);
    expect(await resolveUploadPath(uploads, 'inside.png')).toBe(
      join(uploads, 'originals', 'a.png'),
    );
  });

  it('accepts an upload dir that is itself behind a symlink', async () => {
    const real = join(folder, 'real');
    await mkdir(real);
    await writeFile(join(real, 'photo.png'), 'x');
    await symlink(real, join(folder, 'link'));
    expect(await resolveUploadPath(join(folder, 'link'), 'photo.png')).toBe(
      join(real, 'photo.png'),
    );
  });
});

describe('resolveImageType', () => {
  it('reads the format off the extension', () => {
    expect(resolveImageType('a.png')).toBe('png');
    expect(resolveImageType('A.JPG')).toBe('jpeg');
    expect(resolveImageType('a.jpeg')).toBe('jpeg');
  });

  it.each(['a', 'package.json', 'a.png.ts', 'a.gif'])('rejects %j', (name) => {
    expect(() => resolveImageType(name)).toThrow(/must end in \.png/);
  });
});

describe('resolveRecordingFormat', () => {
  it('maps media + timeline extensions', () => {
    expect(resolveRecordingFormat('demo.mp4')).toBe('video');
    expect(resolveRecordingFormat('demo.webm')).toBe('video');
    expect(resolveRecordingFormat('demo.gif')).toBe('gif');
    expect(resolveRecordingFormat('demo.json')).toBe('timeline');
  });

  it('distinguishes HumanJS scripts from Playwright specs by suffix', () => {
    expect(resolveRecordingFormat('session.ts')).toBe('humanjs');
    expect(resolveRecordingFormat('checkout.spec.ts')).toBe('playwright');
    expect(resolveRecordingFormat('checkout.test.ts')).toBe('playwright');
  });

  it('is case-insensitive', () => {
    expect(resolveRecordingFormat('DEMO.MP4')).toBe('video');
    expect(resolveRecordingFormat('Checkout.Spec.TS')).toBe('playwright');
  });

  it('returns null for unsupported extensions', () => {
    expect(resolveRecordingFormat('demo.txt')).toBeNull();
    expect(resolveRecordingFormat('demo')).toBeNull();
    expect(resolveRecordingFormat('demo.tsx')).toBeNull();
  });
});
