import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Timeline } from '@humanjs/playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UsageError } from './args';
import { confineUploads, parseTimelineText, printable } from './timeline';

const event = { type: 'click', params: { target: '#go' }, tMs: 0, durationMs: 120 };
const parse = (data: unknown): Timeline => parseTimelineText(JSON.stringify(data), 'flow.json');

describe('parseTimelineText', () => {
  it('reads what toTimeline() writes, settings included', () => {
    const file = {
      version: 1,
      name: 'demo',
      personality: 'distracted',
      seed: 42,
      speed: 'fast',
      durationMs: 5,
      events: [event],
    };
    expect(parse(file)).toEqual(file);
  });

  it('accepts a bare list of events written by hand', () => {
    expect(parse([{ type: 'reload' }]).events).toHaveLength(1);
  });

  const BROKEN: readonly [string, string, RegExp][] = [
    ['text that is not JSON', '{ nope', /^flow.json is not valid JSON/],
    ['something else', '{"hello":1}', /^flow.json cannot be replayed: .*--record out.json/s],
    ['no events', '{"events":[]}', /^flow.json contains no events.*nothing to replay/],
    ['a newer format', '{"version":2,"events":[]}', /version 2 is newer/],
    ['a misspelled action', '[{"type":"clik"}]', /event 0: unknown action type "clik"/],
  ];

  for (const [name, text, message] of BROKEN) {
    it(`blames the file, not the parser, for ${name}`, () => {
      expect(() => parseTimelineText(text, 'flow.json')).toThrow(message);
      // UsageError is what the entry point prints without a stack trace.
      expect(() => parseTimelineText(text, 'flow.json')).toThrow(UsageError);
    });
  }
});

describe('printable', () => {
  it('leaves nothing for a terminal to obey', () => {
    expect(printable('\u001b[31mred\u001b[0m\u0007 and\r\nmore\u009b2J')).toBe('red and more');
  });
});

describe('confineUploads', () => {
  let folder: string;
  let uploads: string;

  beforeAll(async () => {
    folder = await realpath(await mkdtemp(join(tmpdir(), 'humanjs-uploads-')));
    uploads = join(folder, 'uploads');
    await mkdir(join(uploads, 'nested'), { recursive: true });
    await writeFile(join(folder, 'outside.txt'), 'private');
    await writeFile(join(uploads, 'cv.pdf'), 'cv');
    await writeFile(join(uploads, 'photo.png'), 'photo');
    await symlink(join(folder, 'outside.txt'), join(uploads, 'link.txt'));
    await symlink(join(uploads, 'cv.pdf'), join(uploads, 'alias.pdf'));
  });

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  const upload = (files: string | string[], extra: object = {}): Timeline =>
    parse([event, { type: 'upload', params: { target: '#file', files }, ...extra }]);
  const filesOf = async (timeline: Timeline, dir?: string) =>
    (await confineUploads(timeline, dir, 'flow.json')).events[1]?.params.files;

  it('stops a timeline with uploads when no folder was given', async () => {
    await expect(filesOf(upload('/home/ana/cv.pdf'))).rejects.toThrow(
      /flow.json attaches files to the page: "cv.pdf".*--upload-dir <dir>/s,
    );
    await expect(filesOf(upload('cv.pdf'))).rejects.toThrow(UsageError);
  });

  it('leaves a timeline without uploads alone', async () => {
    const timeline = parse([event]);
    expect(await confineUploads(timeline, undefined, 'flow.json')).toBe(timeline);
    // This one is not replayed either.
    const failed = upload('cv.pdf', { error: 'Timeout' });
    expect(await confineUploads(failed, undefined, 'flow.json')).toBe(failed);
  });

  it('finds files by name, wherever they were when the flow was recorded', async () => {
    expect(await filesOf(upload('/home/ana/cv.pdf'), uploads)).toBe(join(uploads, 'cv.pdf'));
    expect(await filesOf(upload(['C:\\docs\\cv.pdf', './photo.png']), uploads)).toEqual([
      join(uploads, 'cv.pdf'),
      join(uploads, 'photo.png'),
    ]);
    expect(await filesOf(upload('alias.pdf'), uploads)).toBe(join(uploads, 'cv.pdf'));
  });

  it('settles a file that was recorded without a path, and nothing else', async () => {
    const unresolved = (names: string[]) => ({
      params: { target: '#file', files: 'cv.pdf', unresolved: names },
    });
    const confined = async (names: string[]) =>
      (await confineUploads(upload('', unresolved(names)), uploads, 'flow.json')).events[1]?.params;
    const files = join(uploads, 'cv.pdf');
    expect(await confined(['files'])).toEqual({ target: '#file', files });
    expect(await confined(['target', 'files'])).toEqual({
      target: '#file',
      files,
      unresolved: ['target'],
    });
  });

  it('attaches nothing from outside the folder', async () => {
    const names = ['../outside.txt', join(folder, 'outside.txt'), 'link.txt', '..', '.', '', 'x/'];
    for (const name of names) {
      await expect(filesOf(upload(name), uploads), name).rejects.toThrow(/is not in --upload-dir/);
    }
    await expect(filesOf(upload('nested'), uploads)).rejects.toThrow(/is not a file/);
  });

  it('does not guess between two files of the same name', async () => {
    await expect(filesOf(upload(['a/cv.pdf', 'b/cv.pdf']), uploads)).rejects.toThrow(
      /attaches both "a\/cv.pdf" and "b\/cv.pdf"/,
    );
  });

  it('says when the folder itself is missing', async () => {
    await expect(filesOf(upload('cv.pdf'), join(folder, 'nope'))).rejects.toThrow(
      /--upload-dir not found/,
    );
  });
});
