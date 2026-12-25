import type {
  DwellProfile,
  MouseProfile,
  Personality,
  ReadingProfile,
  ScrollProfile,
  TypingProfile,
} from '../personality';
import { careful, distracted, fast, precise } from '../presets';

/** Names of the four built-in personality presets. */
export type PresetName = 'careful' | 'distracted' | 'fast' | 'precise';

const presets: Record<PresetName, Personality> = {
  careful,
  distracted,
  fast,
  precise,
};

/** Whether `name` is one of the built-in presets. */
export function isPresetName(name: string): name is PresetName {
  // `hasOwn`, because the name may come from a file and `presets.constructor` exists.
  return Object.hasOwn(presets, name);
}

/**
 * Looks a preset up by name. The type only allows the four names, but a name
 * also arrives from a cast, a config file or plain JavaScript, and a session
 * built on `undefined` fails much later, on its first humanized action.
 */
function presetNamed(name: string): Personality {
  if (!isPresetName(name)) {
    throw new Error(
      `Unknown personality ${JSON.stringify(name)}. Expected ${Object.keys(presets).join(', ')}, ` +
        'or a personality object such as blend() returns.',
    );
  }
  return presets[name];
}

/**
 * A preset extended with partial overrides at the top level and on any
 * facet. Unspecified fields fall through to the base preset.
 */
export interface PersonalityExtension {
  readonly extends: PresetName;
  readonly name?: string;
  readonly speed?: number;
  readonly mouse?: Partial<MouseProfile>;
  readonly typing?: Partial<TypingProfile>;
  readonly reading?: Partial<ReadingProfile>;
  readonly scroll?: Partial<ScrollProfile>;
  readonly dwell?: Partial<DwellProfile>;
}

/**
 * Anything that can be passed where a personality is expected.
 * - A preset name (`'careful'`, `'fast'`, …)
 * - A preset + partial overrides via `{ extends: 'careful', … }`
 * - A fully built `Personality` (community packages, results of `blend()`)
 */
export type PersonalityConfig = PresetName | PersonalityExtension | Personality;

/**
 * Resolves any `PersonalityConfig` into a flat `Personality`.
 *
 * Never mutates the base preset — overrides produce a fresh object. The
 * returned `Personality` is safe to share, snapshot, and pass to
 * `createHuman()` or `blend()`.
 *
 * @throws if a preset name, given directly or in `extends`, is not one of the
 *   built-in ones.
 */
export function resolvePersonality(config: PersonalityConfig): Personality {
  if (typeof config === 'string') {
    return presetNamed(config);
  }
  if ('extends' in config) {
    const base = presetNamed(config.extends);
    return {
      name: config.name ?? base.name,
      speed: config.speed ?? base.speed,
      mouse: { ...base.mouse, ...config.mouse },
      typing: { ...base.typing, ...config.typing },
      reading: { ...base.reading, ...config.reading },
      scroll: { ...base.scroll, ...config.scroll },
      dwell: { ...base.dwell, ...config.dwell },
    };
  }
  return config;
}
