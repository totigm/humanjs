import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Recording } from '@humanjs/playwright';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultLabel, describeExport, exportRecording } from './recording-export';
import { temporaryFolder } from './testing';

let folder: string;

beforeEach(async () => {
  folder = await temporaryFolder();
});
afterEach(() => rm(folder, { recursive: true, force: true }));

/** Only what the exporter uses; video fails the way ffmpeg does. */
function recording(log: string[] = []): Recording {
  const writes = (kind: string) => async (path: string) => {
    log.push(kind);
    await writeFile(path, kind);
    return path;
  };
  return {
    toTimeline: writes('timeline'),
    toHumanJS: writes('script'),
    toPlaywright: writes('spec'),
    toGif: writes('gif'),
    toVideo: async () => {
      log.push('video');
      throw new Error('ffmpeg exited with code 1');
    },
    dispose: async () => {
      log.push('dispose');
    },
  } as unknown as Recording;
}

const video = () => ({ path: join(folder, 'demo.mp4'), format: 'video' }) as const;
const spec = () => ({ path: join(folder, 'demo.spec.ts'), format: 'playwright' }) as const;

describe('exportRecording', () => {
  it('writes the other files when one fails, and says which is which', async () => {
    const report = await exportRecording(recording(), [video(), spec()], {
      outputDir: folder,
      label: 'take-1',
    });
    expect(report).toEqual({
      saved: [spec().path],
      failed: [{ name: 'demo.mp4', reason: 'ffmpeg exited with code 1' }],
      fallback: null,
    });
    expect(await readdir(folder)).toEqual(['demo.spec.ts']);
    expect(describeExport(report)).toBe(
      `saved recording to:\n${spec().path}\ncould not write demo.mp4: ffmpeg exited with code 1`,
    );
  });

  it('keeps the timeline when everything fails', async () => {
    const report = await exportRecording(recording(), [video()], {
      outputDir: folder,
      label: 'take-1',
    });
    expect(report.saved).toEqual([]);
    expect(report.fallback).toBe(join(folder, 'take-1.json'));
    expect(await readFile(join(folder, 'take-1.json'), 'utf8')).toBe('timeline');
    expect(describeExport(report)).toContain(join(folder, 'take-1.json'));
  });

  it('keeps it somewhere else when the output folder cannot be used', async () => {
    const blocked = join(folder, 'not-a-folder');
    await writeFile(blocked, '');
    const label = `humanjs-test-${process.pid}-${Date.now()}`;
    const report = await exportRecording(
      recording(),
      [{ path: join(blocked, 'demo.json'), format: 'timeline' }],
      { outputDir: blocked, label },
    );
    expect(report.failed).toHaveLength(1);
    expect(await readFile(report.fallback as string, 'utf8')).toBe('timeline');
    await rm(report.fallback as string);
  });

  it('has the timeline on disk before it starts encoding', async () => {
    const log: string[] = [];
    let onDisk: string[] = [];
    const slow = recording(log);
    slow.toVideo = async (path) => {
      onDisk = await readdir(folder);
      await writeFile(path, 'video');
      return path;
    };
    await exportRecording(slow, [video(), spec()], { outputDir: folder, label: 'take-1' });
    expect(onDisk.sort()).toEqual(['demo.spec.ts', 'take-1.json']);
    expect((await readdir(folder)).sort()).toEqual(['demo.mp4', 'demo.spec.ts']);
    expect(log.at(-1)).toBe('dispose');
  });

  it('does not replace a file unless told to', async () => {
    await mkdir(folder, { recursive: true });
    await writeFile(spec().path, 'mine');
    const refused = await exportRecording(recording(), [spec()], {
      outputDir: folder,
      label: 'take-1',
    });
    expect(refused.failed[0]?.reason).toContain('already exists');
    expect(await readFile(spec().path, 'utf8')).toBe('mine');
    await exportRecording(recording(), [spec()], {
      outputDir: folder,
      label: 'take-2',
      overwrite: true,
    });
    expect(await readFile(spec().path, 'utf8')).toBe('spec');
  });
});

describe('defaultLabel', () => {
  it('keeps what is safe in a file name', () => {
    expect(defaultLabel('Compra de entradas — año 2', 7)).toBe('Compra-de-entradas-año-2-7');
    expect(defaultLabel('../../x', 7)).toBe('x-7');
    expect(defaultLabel('...', 7)).toBe('recording-7');
    expect(defaultLabel(undefined, 7)).toBe('recording-7');
  });
});
