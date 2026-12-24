import { describe, expect, it } from 'vitest';
import { parseCommand } from './commands';
import type { ClientMessage } from './protocol';

describe('parseCommand', () => {
  const commands: ClientMessage[] = [
    { type: 'delete', id: 's1' },
    { type: 'move', id: 's1', toIndex: 2 },
    { type: 'reorder', ids: ['s2', 's1'] },
    { type: 'update', id: 's1', patch: { target: '#a', label: 'sign in', inputValue: '' } },
    { type: 'update', id: 's1', patch: { from: '#a', to: 'point(1, 2)' } },
    { type: 'update', id: 's1', patch: { files: ['./photo.png'] } },
    { type: 'update', id: 's1', patch: { secret: 'APP_PASSWORD' } },
    { type: 'update', id: 's1', patch: { secret: null } },
    { type: 'addAssert', afterId: 's1', kind: 'text', target: 'h1', value: 'Hi' },
    { type: 'addAssert', afterId: null, kind: 'url', value: '/done' },
    { type: 'setPersonality', personality: 'fast' },
    { type: 'export', format: 'spec' },
    { type: 'export', format: 'gif' },
    { type: 'replay' },
    { type: 'cancelReplay' },
  ];
  for (const command of commands) {
    it(`accepts ${JSON.stringify(command)}`, () => {
      expect(parseCommand(command)).toEqual(command);
    });
  }

  it('keeps only the fields a command has', () => {
    expect(
      parseCommand({
        type: 'update',
        id: 's1',
        steps: [],
        patch: { label: 'x', type: 'upload', params: {} },
      }),
    ).toEqual({ type: 'update', id: 's1', patch: { label: 'x' } });
  });

  const refused: [string, unknown][] = [
    ['nothing', undefined],
    ['a string', 'replay'],
    ['a list', [{ type: 'replay' }]],
    ['no type', { id: 's1' }],
    ['an unknown type', { type: 'reset' }],
    ['a name every object has', { type: 'constructor' }],
    ['a missing id', { type: 'delete' }],
    ['a fractional index', { type: 'move', id: 's1', toIndex: 1.5 }],
    ['an index as text', { type: 'move', id: 's1', toIndex: '1' }],
    ['ids that are not text', { type: 'reorder', ids: ['s1', 2] }],
    ['ids that are not a list', { type: 'reorder', ids: 's1' }],
    ['a missing patch', { type: 'update', id: 's1' }],
    ['a patch with a wrong field', { type: 'update', id: 's1', patch: { target: 7 } }],
    ['files that are not paths', { type: 'update', id: 's1', patch: { files: [7] } }],
    ['an oversized label', { type: 'update', id: 's1', patch: { label: 'x'.repeat(5_000) } }],
    ['an unknown assertion', { type: 'addAssert', afterId: null, kind: 'count' }],
    ['an assertion without a place', { type: 'addAssert', kind: 'visible' }],
    ['an unknown format', { type: 'export', format: '../spec' }],
    ['no format', { type: 'export' }],
  ];
  for (const [what, message] of refused) {
    it(`refuses ${what}`, () => {
      expect(parseCommand(message)).toBeNull();
    });
  }
});
