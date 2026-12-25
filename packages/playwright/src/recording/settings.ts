import {
  careful,
  isPresetName,
  type Personality,
  type PersonalityExtension,
  type PresetName,
  resolvePersonality,
} from '@humanjs/core';
import type { Speed } from '../index';
import type { Timeline } from './index';

/**
 * How a session moves, between the objects `createHuman` takes and the JSON a
 * timeline holds. Recording, replay, code export and `parseTimeline` all go
 * through here, so they cannot disagree about what a timeline says.
 */

const SPEEDS: Readonly<Record<Speed, true>> = { human: true, fast: true, instant: true };

/** A live session's personality and seed, as its timeline records them. */
export function describeSettings(
  personality: Personality,
  seed: number | string | undefined,
): Pick<Timeline, 'personality' | 'personalityProfile' | 'seed'> {
  const { name } = personality;
  const isPlainPreset =
    isPresetName(name) && JSON.stringify(resolvePersonality(name)) === JSON.stringify(personality);
  return {
    personality: name,
    ...(isPlainPreset ? {} : { personalityProfile: personality }),
    // As it was given: 42 and '42' seed two different sessions.
    seed: seed ?? null,
  };
}

/** The recorded speed, or `'human'` when the timeline names none we know. */
export function timelineSpeed({ speed }: Pick<Timeline, 'speed'>): Speed {
  return Object.hasOwn(SPEEDS, speed) ? (speed as Speed) : 'human';
}

/**
 * The recorded personality, ready to pass to `createHuman`.
 *
 * Timelines written before `personalityProfile` existed hold only the name of
 * a blend or a custom personality. Nothing can rebuild it from that, so they
 * get `careful`, which is what replaying them has always used.
 */
export function timelinePersonality(
  timeline: Pick<Timeline, 'personality' | 'personalityProfile'>,
): Personality | PresetName {
  if (timeline.personalityProfile !== undefined) return readProfile(timeline.personalityProfile);
  return isPresetName(timeline.personality) ? timeline.personality : 'careful';
}

/**
 * A `personalityProfile` from a file, rebuilt field by field: every setting has
 * to be a number. One that is missing was added to HumanJS after the file was
 * written, and takes `careful`'s value.
 */
export function readProfile(value: unknown): Personality {
  const read = (given: unknown, base: unknown, path: string): unknown => {
    if (given === undefined) return base;
    if (typeof base === 'object' && base !== null) {
      if (typeof given !== 'object' || given === null || Array.isArray(given)) {
        throw new Error(`${path} must be an object`);
      }
      const from = given as Readonly<Record<string, unknown>>;
      return Object.fromEntries(
        Object.entries(base).map(([key, fallback]) => [
          key,
          read(from[key], fallback, `${path}.${key}`),
        ]),
      );
    }
    if (typeof given !== typeof base || (typeof given === 'number' && !Number.isFinite(given))) {
      throw new Error(`${path} must be a ${typeof base}`);
    }
    return given;
  };
  return read(value, careful, 'personalityProfile') as Personality;
}

/**
 * A personality as the shortest config that resolves back to it: its preset,
 * when it is named after one and otherwise `careful`, plus what differs.
 */
export function asExtension(personality: Personality): PersonalityExtension {
  const preset = isPresetName(personality.name) ? personality.name : 'careful';
  const base = resolvePersonality(preset);
  const difference = (value: object, from: object): Record<string, unknown> => {
    const reference = from as Readonly<Record<string, unknown>>;
    const changed: Record<string, unknown> = {};
    for (const [key, setting] of Object.entries(value)) {
      if (typeof setting === 'object' && setting !== null) {
        const inner = difference(setting, (reference[key] ?? {}) as object);
        if (Object.keys(inner).length > 0) changed[key] = inner;
      } else if (setting !== reference[key]) {
        changed[key] = setting;
      }
    }
    return changed;
  };
  return { extends: preset, ...difference(personality, base) };
}
