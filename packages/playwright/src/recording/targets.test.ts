import type { Locator, Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import {
  describeScroll,
  describeTargets,
  parsePointTarget,
  resolveMouseTarget,
  resolveScrollTarget,
} from './targets';

const mainFrame = {};
const page = { mainFrame: () => mainFrame } as unknown as Page;
const locator = (fields: object): Locator =>
  ({ toString: () => "getByText('Go')", ...fields }) as unknown as Locator;

describe('describeTargets', () => {
  it('writes selectors, points and Locators as strings', () => {
    const target = locator({ _selector: 'internal:text="Go"i', _frame: mainFrame });
    expect(describeTargets({ from: { x: 1.5, y: -2 }, to: target }, page)).toEqual({
      from: 'point(1.5, -2)',
      to: 'internal:text="Go"i',
    });
    expect(describeTargets({ target: '#go' }, page)).toEqual({ target: '#go' });
  });

  it('flags a Locator whose selector cannot be read, or starts in another frame', () => {
    for (const fields of [
      {},
      { _selector: 7, _frame: mainFrame },
      { _selector: 'a', _frame: {} },
    ]) {
      expect(describeTargets({ target: locator(fields) }, page)).toEqual({
        target: "getByText('Go')",
        unresolved: ['target'],
      });
    }
  });
});

describe('describeScroll', () => {
  it('covers every target shape, and the container', () => {
    expect(describeScroll(undefined, undefined, page)).toEqual({ target: 'natural' });
    expect(describeScroll({ by: -3 }, '#box', page)).toEqual({ target: 'by:-3', within: '#box' });
    expect(describeScroll('#row', locator({}), page)).toEqual({
      target: '#row',
      within: "getByText('Go')",
      unresolved: ['within'],
    });
  });
});

describe('parsePointTarget', () => {
  it('parses point(x, y) into a Point, whatever way the numbers print', () => {
    expect(parsePointTarget('point(120, 340)')).toEqual({ x: 120, y: 340 });
    expect(parsePointTarget('point(-5.5,10)')).toEqual({ x: -5.5, y: 10 });
    expect(parsePointTarget(`point(${-1e-14}, ${1e21})`)).toEqual({ x: -1e-14, y: 1e21 });
  });

  it('returns null for selectors and empty input', () => {
    expect(parsePointTarget('#id')).toBeNull();
    expect(parsePointTarget('role=button[name="Go"]')).toBeNull();
    expect(parsePointTarget(undefined)).toBeNull();
  });
});

describe('resolveMouseTarget', () => {
  it('returns a Point for raw coordinates and the string for selectors', () => {
    expect(resolveMouseTarget('point(1, 2)')).toEqual({ x: 1, y: 2 });
    expect(resolveMouseTarget('#id')).toBe('#id');
    expect(resolveMouseTarget(null)).toBe('');
  });
});

describe('resolveScrollTarget', () => {
  it('reads distances back and leaves the rest alone', () => {
    expect(resolveScrollTarget('by:-300')).toEqual({ by: -300 });
    expect(resolveScrollTarget('to:Infinity')).toEqual({ to: Number.POSITIVE_INFINITY });
    expect(resolveScrollTarget('natural')).toBe('natural');
    expect(resolveScrollTarget('by:hand')).toBe('by:hand');
  });
});
