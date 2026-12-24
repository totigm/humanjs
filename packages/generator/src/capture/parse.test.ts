import { describe, expect, it } from 'vitest';
import { MAX_VALUE } from '../protocol';
import { parseCapturedAction } from './parse';
import { NAV_INTENT, RETRACT } from './types';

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

  it('keeps the keys that were held during a click, and only those', () => {
    const click = (modifiers: unknown) =>
      parseCapturedAction({ type: 'click', params: { target: '#a', modifiers } });
    expect(click(['Mod', 'Shift'])?.params.modifiers).toEqual(['Mod', 'Shift']);
    for (const other of [[], ['Hyper'], ['Mod', 'Mod'], 'Mod']) expect(click(other)).toBeNull();
  });

  it('keeps the key that ties the versions of a step together', () => {
    const action = { type: 'click', params: { target: '#a' }, key: '1-1' };
    expect(parseCapturedAction(action)).toEqual(action);
    expect(parseCapturedAction({ type: RETRACT, params: {}, key: '1-1' })).toEqual({
      type: RETRACT,
      params: {},
      key: '1-1',
    });
  });

  it('takes the names of uploaded files, and never which files to attach', () => {
    expect(
      parseCapturedAction({
        type: 'upload',
        params: { target: '#f', names: ['photo.png'], files: ['/etc/hosts'] },
      }),
    ).toEqual({
      type: 'upload',
      params: {
        target: '#f',
        names: ['photo.png'],
        files: ['photo.png'],
        unresolved: ['files'],
      },
    });
    // The mark is not the page's to leave out, or to put elsewhere.
    for (const params of [
      { target: '#f' },
      { target: '#f', files: ['/etc/hosts'], unresolved: [] },
    ]) {
      expect(parseCapturedAction({ type: 'upload', params })?.params).toEqual({
        target: '#f',
        names: [],
        files: [],
        unresolved: ['files'],
      });
    }
    expect(
      parseCapturedAction({ type: 'click', params: { target: '#a', unresolved: ['target'] } }),
    ).toEqual({ type: 'click', params: { target: '#a' } });
  });

  it('keeps what the field held afterwards, as long as the text itself is there', () => {
    const typed = { type: 'type', params: { target: '#a' }, inputValue: 'ada', fieldValue: 'ADA' };
    expect(parseCapturedAction(typed)).toEqual(typed);
    expect(
      parseCapturedAction({ type: 'type', params: { target: '#a' }, fieldValue: 'hunter2' }),
    ).toEqual({ type: 'type', params: { target: '#a' } });
    expect(parseCapturedAction({ ...typed, type: 'click' })).toEqual({
      type: 'click',
      params: { target: '#a' },
    });
    expect(parseCapturedAction({ ...typed, fieldValue: 7 })).toBeNull();
  });

  it('keeps the step without its text when there is too much of it', () => {
    const typed = { type: 'paste', params: { target: '#a' }, key: 'k1' };
    const long = 'x'.repeat(MAX_VALUE + 1);
    expect(parseCapturedAction({ ...typed, inputValue: long, fieldValue: long })).toEqual(typed);
    expect(parseCapturedAction({ ...typed, inputValue: 'x', fieldValue: long })).toEqual({
      ...typed,
      inputValue: 'x',
    });
  });

  it('leaves it to the capture layer to say where an action happened', () => {
    const outside = { place: 'popup', url: 'https://example.com' };
    expect(parseCapturedAction({ type: 'click', params: { target: '#a' }, outside })).toEqual({
      type: 'click',
      params: { target: '#a' },
    });
  });

  it('refuses types the recorder never emits', () => {
    // `goto` comes from Playwright's own navigation event: a page asking for
    // one is not the recorder.
    for (const type of ['goto', 'assert', 'sleep', '', 'constructor', 'click\nx']) {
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
      { type: 'selectOption', params: { target: '#a', values: Array(1_000).fill('x') } },
      { type: 'selectOption', params: { target: '#a', values: ['x'.repeat(5_000)] } },
      { type: 'click', params: { target: '#a', candidates: Array(50).fill('#a') } },
      { type: 'click', params: { target: '#a' }, key: 7 },
      { type: 'click', params: { target: '#a' }, key: '' },
      { type: 'click', params: { target: '#a' }, key: 'x'.repeat(65) },
      { type: 'scroll', params: { target: 'to:1', axis: 'z' } },
      { type: 'type', params: { target: '#a', control: 'file' }, inputValue: 'x' },
    ]) {
      expect(parseCapturedAction(payload)).toBeNull();
    }
  });
});
