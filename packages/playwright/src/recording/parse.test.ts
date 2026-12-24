import { describe, expect, it } from 'vitest';
import { blend, careful } from '../index';
import type { Timeline } from './index';
import { parseTimeline } from './parse';

const click = { type: 'click', params: { target: '#go' }, tMs: 0, durationMs: 120 };

describe('parseTimeline', () => {
  it('returns what toTimeline() wrote', () => {
    const timeline: Timeline = {
      version: 1,
      name: 'checkout',
      personality: 'careful+fast@0.50',
      personalityProfile: blend('careful', 'fast', 0.5),
      seed: 42,
      speed: 'fast',
      viewport: { width: 390, height: 844 },
      durationMs: 900,
      events: [
        click,
        { ...click, type: 'type', inputValue: 'a', fieldValue: 'A' },
        { ...click, error: 'Timeout' },
      ],
    };
    expect(parseTimeline(JSON.parse(JSON.stringify(timeline)))).toEqual(timeline);
  });

  it('takes a bare list, and only asks of an event what replaying it needs', () => {
    expect(
      parseTimeline([{ type: 'click', params: { target: '#go' } }, { type: 'reload' }]),
    ).toEqual({
      version: 1,
      personality: 'careful',
      seed: null,
      speed: 'human',
      durationMs: 0,
      events: [
        { type: 'click', params: { target: '#go' }, tMs: 0, durationMs: 0 },
        { type: 'reload', params: {}, tMs: 0, durationMs: 0 },
      ],
    });
  });

  it('keeps what it does not know about', () => {
    const event = {
      ...click,
      targetShifts: [{ dx: 1, dy: 2 }],
      params: { target: '#a', label: 'x' },
    };
    expect(parseTimeline({ pointer: 'touch', events: [event] })).toMatchObject({
      pointer: 'touch',
      events: [event],
    });
  });

  it('reads the timelines written before the profile was stored', () => {
    // Only the name of the blend was kept, and a replay has always used `careful`.
    const old = { version: 1, personality: 'careful+fast@0.50', seed: '42', speed: 'human' };
    expect(parseTimeline({ ...old, events: [click] })).toMatchObject({
      personality: 'careful',
      seed: '42',
    });
  });

  it('fills in a personality setting that is newer than the file', () => {
    const { clickSpread, ...mouse } = careful.mouse;
    const parsed = parseTimeline({
      personality: 'mine',
      personalityProfile: { ...careful, name: 'mine', mouse: { ...mouse, curvature: 0.9 } },
      events: [],
    });
    expect(parsed.personalityProfile?.mouse).toEqual({ ...mouse, curvature: 0.9, clickSpread });
  });

  it('reads a speed that is not one as the default', () => {
    for (const speed of ['warp', 3, { toString: 1 }, null]) {
      expect(parseTimeline({ speed, events: [click] }).speed).toBe('human');
    }
  });

  it('says when a file comes from a newer version', () => {
    expect(() => parseTimeline({ version: 2, events: [click] })).toThrow(
      /timeline version 2 is newer than this package reads.*update @humanjs\/playwright/,
    );
    expect(() => parseTimeline({ version: '1', events: [click] })).toThrow(
      /version "1" is not one/,
    );
  });

  const BROKEN: readonly [string, unknown, RegExp][] = [
    ['null', null, /not a HumanJS timeline/],
    ['an unrelated object', { hello: 1 }, /not a HumanJS timeline/],
    ['an event that is not an object', [click, 'click'], /event 1: .*"type"/],
    [
      'a misspelled type',
      [click, { type: 'clik', params: {} }],
      /event 1: unknown action type "clik"/,
    ],
    ['a type that is an object property', [{ type: 'constructor' }], /unknown action type/],
    ['missing params', [{ type: 'click' }], /event 0 \(click\): params.target must be a string/],
    ['params that are a list', [{ type: 'reload', params: [] }], /params must be an object/],
    ['a wrong param', [{ type: 'sleep', params: { ms: '1' } }], /params.ms must be a number/],
    [
      'an option that does not exist',
      [{ type: 'scroll', params: { target: 'end', axis: 'z' } }],
      /params.axis must be one of x, y/,
    ],
    [
      'an option list of the wrong shape',
      [{ type: 'selectOption', params: { target: 's', values: [{ text: 'a' }] } }],
      /params.values must be/,
    ],
    ['an assertion about nothing', [{ type: 'assert', params: { kind: 'text' } }], /params.target/],
    [
      'a label that is not text',
      [{ ...click, params: { target: '#go', label: { toString: 1 } } }],
      /event 0 \(click\): params.label must be a string/,
    ],
    [
      'an "unresolved" that is not a list of names',
      [{ ...click, params: { target: '#go', unresolved: [{ toString: 1 }] } }],
      /event 0 \(click\): params.unresolved must be a list of param names/,
    ],
    ...[{ width: 390 }, { width: 390, height: '844' }, { width: 0, height: 844 }, '390x844'].map(
      (viewport): [string, unknown, RegExp] => [
        `a viewport of ${JSON.stringify(viewport)}`,
        { viewport, events: [click] },
        /viewport must be \{ width, height \} in whole pixels/,
      ],
    ),
    ['times that are text', [{ ...click, tMs: '0' }], /tMs and durationMs must be numbers/],
    ['a value that is not text', [{ ...click, inputValue: 1 }], /inputValue must be a string/],
    [
      'a personality that is not one',
      { personalityProfile: { ...careful, mouse: { curvature: 'lots' } }, events: [] },
      /personalityProfile.mouse.curvature must be a number/,
    ],
  ];

  for (const [name, value, message] of BROKEN) {
    it(`rejects ${name}`, () => {
      expect(() => parseTimeline(value)).toThrow(message);
    });
  }
});
