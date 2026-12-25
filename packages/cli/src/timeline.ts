/**
 * Reading a recorded timeline file for `replay`.
 *
 * A timeline is what `--record out.json` writes, so it is the one input to
 * this CLI that a user did not type by hand, and it may come from someone
 * else: a bug report, a pull request. What a timeline looks like is
 * `parseTimeline`'s business, in the library that writes it. Here it is tied to
 * a file name, reported as something the user can fix, and kept from choosing
 * which files of this machine it attaches to a page.
 */

import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { parseTimeline, type Timeline } from '@humanjs/playwright';
import { UsageError } from './args';

/**
 * Text that may quote a timeline or a page, made safe to print on one line: a
 * terminal obeys the escape sequences it is sent.
 */
export function printable(text: string): string {
  return stripVTControlCharacters(text)
    .replace(/\p{Cc}+/gu, ' ')
    .trim();
}

/** Parses the text of a timeline file, reporting every problem against `source`. */
export function parseTimelineText(text: string, source: string): Timeline {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new UsageError(`${source} is not valid JSON: ${messageOf(error)}`);
  }

  let timeline: Timeline;
  try {
    timeline = parseTimeline(data);
  } catch (error) {
    throw new UsageError(
      `${source} cannot be replayed: ${messageOf(error)}.\n` +
        'Timelines are produced by `--record out.json`, or by `rec.toTimeline()` in the library.',
    );
  }
  if (timeline.events.length === 0) {
    throw new UsageError(`${source} contains no events — there is nothing to replay.`);
  }
  return timeline;
}

function messageOf(error: unknown): string {
  return printable(error instanceof Error ? error.message : String(error));
}

/**
 * Points every `upload` step at a file in `uploadDir`, by its name alone.
 *
 * A recording holds the path the original script used, which means nothing on
 * another machine, and in a file from someone else could name anything the
 * user can read. So the folder is the user's to give, the path is dropped, and
 * a link that leads out of the folder does not count as being in it.
 *
 * Throws before a browser is opened when the timeline attaches files and there
 * is no folder, or a file is not in it.
 */
export async function confineUploads(
  timeline: Timeline,
  uploadDir: string | undefined,
  source: string,
): Promise<Timeline> {
  // A step that failed while recording is not replayed, so its files don't matter.
  const isUpload = (event: Timeline['events'][number]): boolean =>
    event.type === 'upload' && event.error === undefined;
  const recorded = new Set(
    timeline.events.filter(isUpload).flatMap((event) => event.params.files as string | string[]),
  );
  if (recorded.size === 0) return timeline;

  if (uploadDir === undefined) {
    const names = [...recorded].map((file) => JSON.stringify(baseName(file))).join(', ');
    throw new UsageError(
      `${source} attaches files to the page: ${printable(names)}.\n` +
        'Put them in a folder and pass it as --upload-dir <dir>. Nothing outside it can be attached.',
    );
  }
  const root = await realpath(uploadDir).catch(() => {
    throw new UsageError(`--upload-dir not found: ${uploadDir}`);
  });

  const found = new Map<string, string>();
  const owners = new Map<string, string>();
  for (const file of recorded) {
    const name = baseName(file);
    const owner = owners.get(name);
    if (owner !== undefined) {
      throw new UsageError(
        printable(
          `${source} attaches both ${JSON.stringify(owner)} and ${JSON.stringify(file)}, and --upload-dir can only hold one ${JSON.stringify(name)}. Rename one of them in the timeline.`,
        ),
      );
    }
    owners.set(name, file);
    found.set(file, await fileIn(root, name, uploadDir));
  }

  const locate = (file: string): string => found.get(file) ?? file;
  return {
    ...timeline,
    events: timeline.events.map((event) => {
      if (!isUpload(event)) return event;
      const {
        files,
        unresolved = [],
        ...params
      } = event.params as {
        readonly files: string | string[];
        readonly unresolved?: readonly string[];
      };
      const located = Array.isArray(files) ? files.map(locate) : locate(files);
      // The folder answers for a file whose path the recording never had.
      const missing = unresolved.filter((name) => name !== 'files');
      return {
        ...event,
        params: {
          ...params,
          files: located,
          ...(missing.length > 0 ? { unresolved: missing } : {}),
        },
      };
    }),
  };
}

/** The last part of a path written on any platform. */
function baseName(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? '';
}

async function fileIn(root: string, name: string, uploadDir: string): Promise<string> {
  const path = await realpath(join(root, name)).catch(() => null);
  const inside = path === null ? '' : relative(root, path);
  // '' is the folder itself, which is what the names '' and '.' lead to.
  if (path === null || inside === '' || inside.startsWith('..') || isAbsolute(inside)) {
    throw new UsageError(`${printable(JSON.stringify(name))} is not in --upload-dir ${uploadDir}.`);
  }
  if (!(await stat(path)).isFile()) {
    throw new UsageError(`${printable(JSON.stringify(name))} in --upload-dir is not a file.`);
  }
  return path;
}
