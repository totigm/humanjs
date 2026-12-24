import { describe, expect, it } from 'vitest';
import { replayNote } from './replay-note';

describe('replayNote', () => {
  it('has nothing to say about a step that replays', () => {
    expect(replayNote({ type: 'click', params: { target: '#a' } })).toBeNull();
    expect(replayNote({ type: 'type', params: { target: '#a' } })).toBeNull();
  });

  it('names where a step happened when it was not the page being recorded', () => {
    const step = { type: 'click', params: { target: '#pay' } };
    expect(
      replayNote({ ...step, outside: { place: 'iframe', url: 'https://pay.example/card?x=1' } }),
    ).toContain('an iframe (pay.example)');
    expect(replayNote({ ...step, outside: { place: 'popup', url: 'about:blank' } })).toContain(
      'another tab (about:blank)',
    );
  });

  it('asks for the files of an upload while they are unresolved', () => {
    const params = { target: '#f', names: ['a.png'], files: ['a.png'] };
    expect(replayNote({ type: 'upload', params: { ...params, unresolved: ['files'] } })).toContain(
      'choose the file',
    );
    expect(replayNote({ type: 'upload', params })).toBeNull();
  });

  it('names the keys that were held during a click', () => {
    const click = (modifiers: string[]) =>
      replayNote({ type: 'click', params: { target: '#a', modifiers } });
    expect(click(['Mod'])).toContain('done with Ctrl or Cmd held down');
    expect(click(['Mod', 'Shift'])).toContain('Ctrl or Cmd and Shift');
  });

  it('says that no primitive sets a field with a picker of its own', () => {
    expect(replayNote({ type: 'type', params: { target: '#d', control: 'date' } })).toContain(
      'human.type() cannot set a date field',
    );
  });
});
