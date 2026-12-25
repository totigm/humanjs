import { describe, expect, it } from 'vitest';
import { recordingNeedsFrames, resolveRecordingFormat } from './format';

describe('resolveRecordingFormat', () => {
  it.each([
    ['demo.mp4', 'video'],
    ['demo.webm', 'video'],
    ['demo.gif', 'gif'],
    ['demo.json', 'timeline'],
    ['demo.ts', 'humanjs'],
    // Both end in `.ts` too; the longer extension has to win.
    ['demo.spec.ts', 'playwright'],
    ['demo.test.ts', 'playwright'],
    ['out.d/DEMO.MP4', 'video'],
  ])('%s is a %s', (path, format) => {
    expect(resolveRecordingFormat(path)).toBe(format);
  });

  it.each(['demo.avi', 'demo', 'mp4', 'demo.mp4/'])('refuses %s and lists what works', (path) => {
    expect(() => resolveRecordingFormat(path)).toThrowError(/\.mp4 or \.webm.*\.gif.*\.json.*\.ts/);
  });
});

describe('recordingNeedsFrames', () => {
  it('is true only for what is made of pictures', () => {
    expect(recordingNeedsFrames('video')).toBe(true);
    expect(recordingNeedsFrames('gif')).toBe(true);
    expect(recordingNeedsFrames('timeline')).toBe(false);
    expect(recordingNeedsFrames('playwright')).toBe(false);
    expect(recordingNeedsFrames('humanjs')).toBe(false);
  });
});
