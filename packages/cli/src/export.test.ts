import { resolve } from 'node:path';
import type { Recording } from '@humanjs/playwright';
import { describe, expect, it, vi } from 'vitest';
import { UsageError } from './args';
import { assertRecordFormat, exportRecording, suffixFilename, viewportSuffix } from './export';

describe('assertRecordFormat', () => {
  it('says what a supported name will be written as', () => {
    expect(assertRecordFormat('clip.mp4')).toBe('video');
    // `.ts` too, but the more specific extension is the one that was meant.
    expect(assertRecordFormat('checkout.spec.ts')).toBe('playwright');
  });

  it.each(['clip.avi', 'clip', 'clip.mov'])('lists every extension when it rejects %s', (name) => {
    expect(() => assertRecordFormat(name)).toThrow(UsageError);
    expect(() => assertRecordFormat(name)).toThrow(/\.mp4.*\.gif.*\.json.*\.spec\.ts/s);
  });
});

describe('exportRecording', () => {
  function fakeRecording(save: () => Promise<string>) {
    const order: string[] = [];
    const recording = {
      save: vi.fn(async (path: string) => {
        order.push(`save ${path}`);
        return save();
      }),
      dispose: vi.fn(async () => {
        order.push('dispose');
      }),
    } as unknown as Recording;
    return { recording, order };
  }

  it('writes a .ts as a flow, which `run` takes', async () => {
    const { recording, order } = fakeRecording(async () => '');
    const toHumanJS = vi.fn(async () => '');
    await exportRecording(Object.assign(recording, { toHumanJS }), 'flow.ts');
    expect(toHumanJS).toHaveBeenCalledWith(resolve('flow.ts'), { flow: true });
    expect(order).toEqual(['dispose']);
  });

  it('frees the frames once the file is written', async () => {
    const { recording, order } = fakeRecording(async () => '');
    await exportRecording(recording, 'clip.mp4');
    expect(order).toEqual([`save ${resolve('clip.mp4')}`, 'dispose']);
  });

  it('frees them when it could not be written too, and still says why', async () => {
    const { recording, order } = fakeRecording(() => Promise.reject(new Error('disk full')));
    await expect(exportRecording(recording, 'clip.mp4')).rejects.toThrow('disk full');
    expect(order).toEqual([`save ${resolve('clip.mp4')}`, 'dispose']);
  });
});

describe('suffixFilename', () => {
  it.each([
    ['tour.gif', 'tour-1440x900.gif'],
    ['clip.mp4', 'clip-1440x900.mp4'],
    ['session.json', 'session-1440x900.json'],
    ['flow.ts', 'flow-1440x900.ts'],
  ])('suffixes %s before the extension', (input, expected) => {
    expect(suffixFilename(input, '1440x900')).toBe(expected);
  });

  it('keeps a two-part .spec.ts intact', () => {
    // path.extname sees only ".ts" here, which would produce
    // flow.spec-1440x900.ts and silently demote the file to a plain script.
    expect(suffixFilename('flow.spec.ts', '390x844')).toBe('flow-390x844.spec.ts');
  });

  it('keeps .test.ts intact too', () => {
    expect(suffixFilename('flow.test.ts', '390x844')).toBe('flow-390x844.test.ts');
  });

  it('preserves the directory part of a path', () => {
    expect(suffixFilename('out/tour.gif', '800x600')).toBe('out/tour-800x600.gif');
  });

  it('appends when there is no recognised extension', () => {
    expect(suffixFilename('tour', '800x600')).toBe('tour-800x600');
  });
});

describe('viewportSuffix', () => {
  it('renders the size as it was typed', () => {
    expect(viewportSuffix({ width: 1440, height: 900 })).toBe('1440x900');
  });
});
