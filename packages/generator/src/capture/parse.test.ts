import { describe, expect, it } from 'vitest';
import { NAV_INTENT, parseCapturedAction } from './parse';

describe('parseCapturedAction', () => {
  it('passes on what the recorder sends', () => {
    const action = { type: 'click', params: { target: '#go', candidates: ['#go', 'text=Go'] } };
    expect(parseCapturedAction(action)).toEqual(action);
  });

  it('keeps the typed value, and its absence when the field was masked', () => {
    const params = { target: '#a', candidates: ['#a'] };
    expect(parseCapturedAction({ type: 'type', params, inputValue: 'hi' })?.inputValue).toBe('hi');
    expect(parseCapturedAction({ type: 'type', params })).toEqual({ type: 'type', params });
  });

  it('accepts the gesture ping', () => {
    expect(parseCapturedAction({ type: NAV_INTENT, params: {} })).toEqual({
      type: NAV_INTENT,
      params: {},
    });
  });

  it('refuses types the recorder never emits', () => {
    // `goto` comes from Playwright's own navigation event, and nothing in the
    // page can attach a file: a page asking for either is not the recorder.
    for (const type of ['goto', 'upload', 'assert', 'sleep', '', 'constructor', 'click\nx']) {
      expect(parseCapturedAction({ type, params: {} })).toBeNull();
    }
  });

  it('leaves out params the action does not have', () => {
    expect(
      parseCapturedAction({
        type: 'click',
        params: { target: '#go', files: ['/x'], secret: 'HOME', label: 'hi' },
        inputValue: 'x',
      }),
    ).toEqual({ type: 'click', params: { target: '#go' } });
  });

  it('refuses malformed and oversized payloads', () => {
    for (const payload of [
      null,
      'click',
      [],
      { type: 'click' },
      { type: 'click', params: null },
      { type: 'click', params: [] },
      { type: 'click', params: { target: 7 } },
      { type: 'click', params: { target: 'x'.repeat(5_000) } },
      { type: 'type', params: { target: '#a' }, inputValue: { length: 1 } },
      { type: 'type', params: { target: '#a' }, inputValue: 'x'.repeat(100_001) },
      { type: 'selectOption', params: { target: '#a', values: Array(1_000).fill('x') } },
      { type: 'selectOption', params: { target: '#a', values: ['x'.repeat(5_000)] } },
    ]) {
      expect(parseCapturedAction(payload)).toBeNull();
    }
  });
});
