/** What a recording can be written as. */
export type RecordingFormat = 'gif' | 'humanjs' | 'playwright' | 'timeline' | 'video';

/**
 * Most specific first: `.spec.ts` and `.test.ts` also end in `.ts`, and
 * matching that one before them would write every test as a plain script.
 */
const FORMAT_BY_EXTENSION: readonly (readonly [extension: string, format: RecordingFormat])[] = [
  ['.mp4', 'video'],
  ['.webm', 'video'],
  ['.gif', 'gif'],
  ['.json', 'timeline'],
  ['.spec.ts', 'playwright'],
  ['.test.ts', 'playwright'],
  ['.ts', 'humanjs'],
];

/**
 * The format a filename asks for, by its extension — the rule behind
 * `Recording.save()`. Throws on anything else, listing what is supported, so
 * calling it before a session starts turns a typo into an instant error
 * instead of a finished take with nowhere to go.
 */
export function resolveRecordingFormat(path: string): RecordingFormat {
  const lower = path.toLowerCase();
  const match = FORMAT_BY_EXTENSION.find(([extension]) => lower.endsWith(extension));
  if (!match) {
    throw new Error(
      `Cannot save a recording to "${path}": the extension picks the format, and this one is ` +
        'not supported. Use .mp4 or .webm (video), .gif, .json (timeline), ' +
        '.spec.ts or .test.ts (Playwright test), or .ts (HumanJS script).',
    );
  }
  return match[1];
}

/**
 * Whether a format is made from captured frames. The others are written from
 * the action log, so recording for them can skip the screenshots entirely.
 */
export function recordingNeedsFrames(format: RecordingFormat): boolean {
  return format === 'video' || format === 'gif';
}
