import type { TimelineEvent } from '@humanjs/playwright';
import { describe, expect, it } from 'vitest';
import { MAX_SIZE, MAX_STEPS, TimelineStore } from './timeline-store';

function ev(
  type: string,
  params: Record<string, unknown> = {},
  inputValue?: string,
): TimelineEvent {
  return {
    type,
    params,
    tMs: 0,
    durationMs: 0,
    ...(inputValue === undefined ? {} : { inputValue }),
  };
}

function seed(...types: string[]): TimelineStore {
  const store = new TimelineStore();
  for (const t of types) store.append(ev(t, { target: `#${t}` }));
  return store;
}

describe('TimelineStore', () => {
  it('assigns stable, unique ids on append', () => {
    const store = seed('click', 'type');
    const ids = store.list().map((s) => s.id);
    expect(ids).toEqual(['s1', 's2']);
  });

  it('deletes by id', () => {
    const store = seed('click', 'type', 'press');
    const [, second] = store.list();
    store.delete(second?.id ?? '');
    expect(store.list().map((s) => s.type)).toEqual(['click', 'press']);
  });

  it('moves a step to a new index', () => {
    const store = seed('a', 'b', 'c');
    const last = store.list()[2];
    store.move(last?.id ?? '', 0);
    expect(store.list().map((s) => s.type)).toEqual(['c', 'a', 'b']);
  });

  it('clamps an out-of-range move', () => {
    const store = seed('a', 'b');
    const first = store.list()[0];
    store.move(first?.id ?? '', 99);
    expect(store.list().map((s) => s.type)).toEqual(['b', 'a']);
  });

  it('reorders to a full id order', () => {
    const store = seed('a', 'b', 'c');
    const [a, b, c] = store.list();
    store.reorder([c?.id ?? '', a?.id ?? '', b?.id ?? '']);
    expect(store.list().map((s) => s.type)).toEqual(['c', 'a', 'b']);
  });

  it('keeps unmentioned steps at the end when reordering', () => {
    const store = seed('a', 'b', 'c');
    const [a, , c] = store.list();
    // Only mention two ids (e.g. a step captured mid-drag isn't in the list).
    store.reorder([c?.id ?? '', a?.id ?? '']);
    expect(store.list().map((s) => s.type)).toEqual(['c', 'a', 'b']);
  });

  it('updates the chosen selector, label, and value', () => {
    const store = seed('type');
    const id = store.list()[0]?.id ?? '';
    store.update(id, {
      target: 'role=textbox[name="Email"]',
      label: 'enter email',
      inputValue: 'a@b.com',
    });
    const step = store.list()[0];
    expect(step?.params.target).toBe('role=textbox[name="Email"]');
    expect(step?.params.label).toBe('enter email');
    expect(step?.inputValue).toBe('a@b.com');
  });

  it('sets and clears a secret flag', () => {
    const store = seed('type');
    const id = store.list()[0]?.id ?? '';
    store.update(id, { secret: 'API_TOKEN' });
    expect(store.list()[0]?.params.secret).toBe('API_TOKEN');
    store.update(id, { secret: null });
    expect(store.list()[0]?.params.secret).toBeUndefined();
  });

  it('inserts an assertion after a given step', () => {
    const store = seed('click', 'press');
    const firstId = store.list()[0]?.id ?? '';
    store.addAssert(firstId, 'visible', '.banner');
    expect(store.list().map((s) => s.type)).toEqual(['click', 'assert', 'press']);
    expect(store.list()[1]?.params).toEqual({ kind: 'visible', target: '.banner' });
  });

  it('appends an assertion at the end when afterId is null', () => {
    const store = seed('click');
    store.addAssert(null, 'url', undefined, '/done');
    const last = store.list().at(-1);
    expect(last?.type).toBe('assert');
    expect(last?.params).toEqual({ kind: 'url', value: '/done' });
  });

  it('appends an assertion whose step was deleted meanwhile', () => {
    const store = seed('click', 'press');
    const firstId = store.list()[0]?.id ?? '';
    store.delete(firstId);
    store.addAssert(firstId, 'visible', '.banner');
    expect(store.list().map((s) => s.type)).toEqual(['press', 'assert']);
  });

  it('never changes a list it has handed out', () => {
    const store = seed('a', 'b', 'c');
    const before = store.list();
    const ids = before.map((s) => s.id);
    store.append(ev('d'));
    store.move(ids[2] ?? '', 0);
    store.addAssert(ids[0] ?? '', 'visible', '.banner');
    store.update(ids[1] ?? '', { label: 'changed' });
    store.reorder([...ids].reverse());
    store.delete(ids[0] ?? '');
    expect(before.map((s) => s.type)).toEqual(['a', 'b', 'c']);
    expect(before.map((s) => s.params.label)).toEqual([undefined, undefined, undefined]);
  });

  it('takes no more captures once it is full', () => {
    const store = new TimelineStore();
    for (let i = 0; i < MAX_STEPS; i += 1) expect(store.append(ev('click'))).toBe(true);
    expect(store.full).toBe(true);
    expect(store.append(ev('click'))).toBe(false);
    expect(store.list()).toHaveLength(MAX_STEPS);
  });

  it('is full after fewer steps when they are long ones', () => {
    const store = new TimelineStore();
    const long = 'x'.repeat(100_000);
    while (!store.full) store.append(ev('type', { target: '#a' }, long));
    expect(store.list().length).toBeLessThanOrEqual(MAX_SIZE / long.length);
    expect(store.append(ev('click'))).toBe(false);

    store.delete(store.list()[0]?.id ?? '');
    expect(store.append(ev('click'))).toBe(true);
  });

  it('changes the step a captured action is a new version of', () => {
    const store = new TimelineStore();
    const typed = (inputValue: string, type = 'type') => ({
      type,
      params: { target: '#name', candidates: ['#name', '#other'] },
      inputValue,
      key: 'k1',
    });
    store.capture(typed('hel', 'paste'));
    store.capture({ type: 'press', params: { key: 'Tab' }, key: 'k2' });
    const id = store.list()[0]?.id ?? '';
    store.update(id, { target: '#other', label: 'name', secret: 'NAME' });
    store.capture(typed('hello'));

    expect(store.list().map((s) => s.type)).toEqual(['type', 'press']);
    expect(store.list()[0]).toMatchObject({
      id,
      inputValue: 'hello',
      params: { target: '#other', label: 'name', secret: 'NAME' },
    });
  });

  it('forgets the value when the new version of a step is masked', () => {
    const store = new TimelineStore();
    store.capture({ type: 'type', params: { target: '#pin' }, inputValue: '12', key: 'k1' });
    store.capture({ type: 'type', params: { target: '#pin' }, key: 'k1' });
    expect(store.list()).toHaveLength(1);
    expect(store.list()[0]).not.toHaveProperty('inputValue');
  });

  it('adds the step again when its first version was deleted', () => {
    const store = new TimelineStore();
    const click = { type: 'click', params: { target: '#a' }, key: 'k1' };
    store.capture(click);
    store.delete(store.list()[0]?.id ?? '');
    store.capture(click);
    expect(store.list().map((s) => s.type)).toEqual(['click']);
  });

  it('does not take two actions without a key for the same step', () => {
    const store = new TimelineStore();
    store.capture({ type: 'click', params: { target: '#a' } });
    store.capture({ type: 'click', params: { target: '#b' } });
    expect(store.list().map((s) => s.params.target)).toEqual(['#a', '#b']);
  });

  it('keeps a step as it was when there is no room for the new version', () => {
    const store = new TimelineStore();
    const typed = (key: string, inputValue: string) => ({
      type: 'type',
      params: { target: '#a' },
      inputValue,
      key,
    });
    store.capture(typed('k1', 'short'));
    const long = 'x'.repeat(100_000);
    for (let i = 0; !store.full; i += 1) store.capture(typed(`long-${i}`, long));

    expect(store.capture(typed('k1', long))).toBe(false);
    expect(store.list()[0]?.inputValue).toBe('short');
    expect(store.capture(typed('k1', 'none'))).toBe(true);
  });

  it('takes back a step the recorder retracts, and only that one', () => {
    const store = new TimelineStore();
    store.capture({ type: 'click', params: { target: '#a' }, key: 'k1' });
    store.capture({ type: 'click', params: { target: '#b' }, key: 'k2' });
    store.retract('k2');
    store.retract('unknown');
    expect(store.list().map((s) => s.params.target)).toEqual(['#a']);
  });

  it('sets the endpoints of a drag', () => {
    const store = seed('drag');
    store.update(store.list()[0]?.id ?? '', { from: '#a', to: 'point(1, 2)' });
    expect(store.list()[0]?.params).toMatchObject({ from: '#a', to: 'point(1, 2)' });
  });

  it('keeps an upload marked until every file has a path', () => {
    const store = new TimelineStore();
    const names = ['a.png', 'b.png'];
    store.append(ev('upload', { target: '#f', names, files: names, unresolved: ['files'] }));
    const id = store.list()[0]?.id ?? '';

    store.update(id, { files: ['./a.png', ' '] });
    expect(store.list()[0]?.params).toMatchObject({
      files: ['./a.png', 'b.png'],
      unresolved: ['files'],
    });
    store.update(id, { files: ['./a.png', './b.png'] });
    expect(store.list()[0]?.params).toEqual({ target: '#f', names, files: ['./a.png', './b.png'] });
    store.update(id, { files: ['./a.png', ''] });
    expect(store.list()[0]?.params.unresolved).toEqual(['files']);
  });

  it('keeps what a field held in step with the text that goes in', () => {
    const store = new TimelineStore();
    const typed = (key: string, inputValue: string, fieldValue: string) =>
      store.capture({ type: 'type', params: { target: '#a' }, inputValue, fieldValue, key });
    typed('k1', 'ada', 'ada');
    typed('k2', 'ada', 'ADA');
    for (const { id } of store.list()) store.update(id, { inputValue: 'grace' });

    const [plain, reformatted] = store.list();
    expect(plain).toMatchObject({ inputValue: 'grace', fieldValue: 'grace' });
    // The page changes what goes in, so only typing it again would tell.
    expect(reformatted?.inputValue).toBe('grace');
    expect(reformatted).not.toHaveProperty('fieldValue');

    store.capture({ type: 'type', params: { target: '#a' }, key: 'k1' });
    expect(store.list()[0]).not.toHaveProperty('fieldValue');
  });
});
