import type { Point } from '@humanjs/core';
import type { ElementHandle, Locator, Page } from 'playwright';
import type { FormTarget, SelectOptionValues, UploadFiles } from '../forms';
import type { MouseTarget } from '../mouse';
import type { ScrollTarget } from '../scroll';

/**
 * How a target is written into a timeline, and read back. A timeline is JSON,
 * so every target becomes a string: a selector as it is, coordinates as
 * `point(x, y)`, a scroll distance as `by:300` or `to:0`.
 */

/** A number as `String()` writes it, exponents and `Infinity` included. */
const NUMBER = String.raw`-?(?:\d+(?:\.\d+)?(?:e[+-]?\d+)?|Infinity)`;
const POINT = new RegExp(String.raw`^point\((${NUMBER}),\s*(${NUMBER})\)$`);
const DISTANCE = new RegExp(`^(by|to):(${NUMBER})$`);

function isPoint(target: MouseTarget): target is Point {
  return typeof target === 'object' && 'x' in target && 'y' in target;
}

/**
 * The selector a Locator stands for, in the form `page.locator()` accepts, or
 * null when there is none to be had.
 *
 * Playwright has no public way to ask: `toString()` prints code for people to
 * read. `_selector` is the string its own trace viewer and codegen work with,
 * and it has been there, unchanged, from 1.49 to today. Both private fields are
 * checked rather than trusted, so a version without them yields null, and an
 * integration test runs this on the oldest and newest Playwright we support.
 */
function selectorOf(locator: Locator, page: Page): string | null {
  const { _selector, _frame } = locator as unknown as Record<string, unknown>;
  if (typeof _selector !== 'string') return null;
  // A Locator made from an iframe's `Frame` starts looking inside that frame,
  // which its selector does not say. (One made with `frameLocator` does say it.)
  return _frame === page.mainFrame() ? _selector : null;
}

/**
 * Describes an action's targets as timeline params, each under its own name.
 *
 * A Locator without a selector is described by its printed form, for people to
 * read, and its param is listed in `unresolved`. That text is not a selector,
 * so replaying or exporting it as one would act on the wrong thing or nothing.
 */
export function describeTargets(
  targets: Readonly<Record<string, MouseTarget>>,
  page: Page,
): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  const unresolved: string[] = [];
  for (const [name, target] of Object.entries(targets)) {
    if (typeof target === 'string') {
      params[name] = target;
    } else if (isPoint(target)) {
      params[name] = `point(${target.x}, ${target.y})`;
    } else {
      const selector = selectorOf(target, page);
      params[name] = selector ?? String(target);
      if (selector === null) unresolved.push(name);
    }
  }
  return unresolved.length > 0 ? { ...params, unresolved } : params;
}

/**
 * Like {@link describeTargets}, for an upload.
 *
 * Paths are kept. A file made in memory has only a name, and its contents do
 * not belong in a timeline, so `files` is listed in `unresolved`: a file that
 * happens to have that name is another file.
 */
export function describeUpload(
  target: FormTarget,
  files: UploadFiles,
  page: Page,
): Record<string, unknown> {
  const { unresolved = [], ...params } = describeTargets({ target }, page);
  const nameOf = (file: string | { readonly name: string }): string =>
    typeof file === 'string' ? file : file.name;
  const missing = [
    ...(unresolved as string[]),
    ...([files].flat().every((file) => typeof file === 'string') ? [] : ['files']),
  ];
  return {
    ...params,
    files: Array.isArray(files) ? files.map(nameOf) : nameOf(files as string),
    ...(missing.length > 0 ? { unresolved: missing } : {}),
  };
}

/** The options of a `selectOption`. One given as an element is described by its value. */
export async function describeOptions(values: SelectOptionValues): Promise<unknown> {
  const asData = async (option: unknown): Promise<unknown> => {
    if (typeof option !== 'object' || option === null || !('evaluate' in option)) return option;
    const element = option as ElementHandle<HTMLOptionElement>;
    // An element that cannot be asked cannot be selected either. The action says so.
    const value = await element.evaluate(({ value }) => value).catch(() => String(element));
    return { value };
  };
  return Array.isArray(values) ? Promise.all(values.map(asData)) : asData(values);
}

/** Like {@link describeTargets}, for the target and options of a scroll. */
export function describeScroll(
  target: ScrollTarget | undefined,
  within: string | Locator | undefined,
  page: Page,
): Record<string, unknown> {
  let described: string | Locator;
  if (target === undefined) described = 'natural';
  else if (typeof target === 'string') described = target;
  else if ('by' in target) described = `by:${target.by}`;
  else if ('to' in target) described = `to:${target.to}`;
  else described = target;
  return describeTargets({ target: described, ...(within ? { within } : {}) }, page);
}

/** Parse a recorded target description into a {@link Point}, or `null` if it's a selector. */
export function parsePointTarget(desc: unknown): Point | null {
  const match = String(desc ?? '').match(POINT);
  return match ? { x: Number(match[1]), y: Number(match[2]) } : null;
}

/**
 * A recorded target as a runtime mouse target: a {@link Point} for raw
 * coordinates, otherwise the selector string.
 */
export function resolveMouseTarget(desc: unknown): Point | string {
  return parsePointTarget(desc) ?? String(desc ?? '');
}

/** A recorded scroll target as `human.scroll` takes it. */
export function resolveScrollTarget(
  desc: string,
): string | { readonly by: number } | { readonly to: number } {
  const match = desc.match(DISTANCE);
  if (!match) return desc;
  const pixels = Number(match[2]);
  return match[1] === 'by' ? { by: pixels } : { to: pixels };
}
