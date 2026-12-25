import { ACTION_TYPES, actionFor } from './actions';
import type { Timeline, TimelineEvent } from './index';
import { readProfile, timelinePersonality, timelineSpeed } from './settings';

/** The timeline format this package writes, and the only one it reads. */
const VERSION = 1;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Checks that parsed JSON is a {@link Timeline} this package can replay and
 * export, and returns it as one.
 *
 * Takes what `Recording.toTimeline()` writes, or a bare array of events, which
 * is what someone writing one by hand reaches for. Throws on anything a replay
 * would otherwise trip over with a browser already open, or worse, pass over:
 * a newer format, an action type that does not exist, params that are missing
 * or of the wrong type. The message names the event by its index.
 *
 * Settings the file leaves out get the values `createHuman` would use.
 *
 * @example
 * ```ts
 * const timeline = parseTimeline(JSON.parse(await readFile('flow.json', 'utf8')));
 * await replayTimeline(page, timeline);
 * ```
 */
export function parseTimeline(value: unknown): Timeline {
  const file = Array.isArray(value) ? { events: value } : value;
  if (!isRecord(file) || !Array.isArray(file.events)) {
    throw new Error(
      'not a HumanJS timeline: expected an object with an "events" array, or an array of events',
    );
  }
  checkVersion(file.version);

  // `null` is how Playwright writes a page that is as big as its window.
  const { viewport = null, ...rest } = file;
  const recorded = {
    personality: typeof file.personality === 'string' ? file.personality : 'careful',
    ...(file.personalityProfile === undefined
      ? {}
      : { personalityProfile: readProfile(file.personalityProfile) }),
  };
  // A name that resolves to nothing reads as what a replay will use instead.
  const personality = timelinePersonality(recorded);

  return {
    ...rest,
    version: VERSION,
    name: typeof file.name === 'string' ? file.name : undefined,
    ...recorded,
    ...(typeof personality === 'string' ? { personality } : {}),
    seed: typeof file.seed === 'string' || typeof file.seed === 'number' ? file.seed : null,
    speed: timelineSpeed({ speed: typeof file.speed === 'string' ? file.speed : '' }),
    ...(viewport === null ? {} : { viewport: readViewport(viewport) }),
    durationMs: typeof file.durationMs === 'number' ? file.durationMs : 0,
    events: file.events.map(parseEvent),
  };
}

function readViewport(value: unknown): NonNullable<Timeline['viewport']> {
  const { width, height } = isRecord(value) ? value : {};
  const isSize = (side: unknown): side is number => Number.isInteger(side) && Number(side) > 0;
  if (!isSize(width) || !isSize(height)) {
    throw new Error('viewport must be { width, height } in whole pixels');
  }
  return { width, height };
}

function isNames(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((name) => typeof name === 'string');
}

function checkVersion(version: unknown): void {
  if (version === undefined || version === VERSION) return;
  const found = `timeline version ${JSON.stringify(version)}`;
  throw new Error(
    typeof version === 'number' && version > VERSION
      ? `${found} is newer than this package reads (${VERSION}): update @humanjs/playwright`
      : `${found} is not one this package reads (${VERSION})`,
  );
}

function parseEvent(value: unknown, index: number): TimelineEvent {
  const fail = (problem: string): never => {
    throw new Error(`event ${index}${label}: ${problem}`);
  };
  let label = '';
  if (!isRecord(value) || typeof value.type !== 'string') {
    return fail('every event must be an object with a "type"');
  }
  const { type, params = {}, tMs = 0, durationMs = 0, inputValue, fieldValue, error } = value;

  const definition = actionFor(type);
  if (definition === undefined) {
    return fail(`unknown action type ${JSON.stringify(type)}. Known: ${ACTION_TYPES.join(', ')}`);
  }
  label = ` (${type})`;

  const problem = definition.problem(params);
  if (problem !== null) return fail(problem);
  const { label: title, unresolved } = params as Readonly<Record<string, unknown>>;
  if (title !== undefined && typeof title !== 'string')
    return fail('params.label must be a string');
  if (unresolved !== undefined && !isNames(unresolved)) {
    return fail('params.unresolved must be a list of param names');
  }
  if (!Number.isFinite(tMs) || !Number.isFinite(durationMs)) {
    return fail('tMs and durationMs must be numbers');
  }
  for (const [name, text] of Object.entries({ inputValue, fieldValue, error })) {
    if (text !== undefined && typeof text !== 'string') return fail(`${name} must be a string`);
  }
  return { ...value, type, params, tMs, durationMs } as TimelineEvent;
}
