import { vi } from 'vitest';
import { findHidingPanelInPage } from '../mouse/panels';

/**
 * Test support for the mocked-`Page` unit tests. Not part of the build.
 *
 * The mouse primitives commit through the locator — `locator.click({ position })`,
 * `locator.hover({ position })` — rather than at raw coordinates, so that a
 * humanized action carries Playwright's actionability checks. A hand-rolled
 * mock locator knows nothing about that, and a test that wants to assert
 * "the click landed at (x, y)" would have nothing to look at.
 *
 * These helpers give a mock locator those actions, behaving the way the real
 * ones do as far as a unit test can observe: the position is resolved against
 * the locator's current bounding box and the event lands on the page's mouse.
 * The checks themselves (covered, disabled, moving) are Playwright's and are
 * exercised against a real browser in `*.integration.test.ts`.
 */

/** Whatever `vi.fn()` returns — the shape every hand-rolled mock here uses. */
type Mock = ReturnType<typeof vi.fn>;

/**
 * Invokes a mock as a plain function. `vi.fn()` is typed as possibly a
 * constructor, which makes it uncallable without narrowing; every mock
 * these helpers touch is a function.
 */
function call(mock: Mock | undefined, ...args: unknown[]): unknown {
  return (mock as unknown as ((...args: unknown[]) => unknown) | undefined)?.(...args);
}

interface MockBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface PointerOptions {
  readonly position?: { readonly x: number; readonly y: number };
  readonly [key: string]: unknown;
}

interface MockMouse {
  readonly click?: Mock;
  readonly move?: Mock;
}

/** A mock locator: at minimum it can report a bounding box. */
interface MockLocatorLike {
  boundingBox: Mock;
  click?: Mock;
  hover?: Mock;
  waitFor?: Mock;
  evaluate?: Mock;
}

const wired = new WeakSet<object>();

/** The box the locator most recently reported, without asking it again. */
async function currentBox(locator: MockLocatorLike): Promise<MockBox | null> {
  const last = locator.boundingBox.mock.results.at(-1);
  if (last) return (await last.value) as MockBox | null;
  return (await call(locator.boundingBox)) as MockBox | null;
}

/**
 * Makes a mock locator behave like one that can be acted on, dispatching its
 * pointer actions to `mouse`. Existing `click` / `hover` mocks are kept (so
 * call assertions on them still work) and given the forwarding behavior.
 * Safe to call twice on the same locator.
 */
export function actionable<T extends MockLocatorLike>(locator: T, mouse: MockMouse): T {
  if (wired.has(locator)) return locator;
  wired.add(locator);

  locator.waitFor ??= vi.fn().mockResolvedValue(undefined);
  // Asked about the spot an action is aimed at: a mock element fills its box,
  // has no border, nothing covers it, and it is not inside a panel.
  locator.evaluate ??= vi.fn(async (question: unknown) =>
    question === findHidingPanelInPage
      ? null
      : {
          moved: null,
          border: { left: 0, top: 0 },
          isOnElement: true,
          isCovered: false,
          isEmbedded: false,
        },
  );

  locator.click ??= vi.fn();
  locator.click.mockImplementation(async (options: PointerOptions = {}) => {
    const { position, ...rest } = options;
    if (!position) return;
    const box = await currentBox(locator);
    if (box) await call(mouse.click, box.x + position.x, box.y + position.y, rest);
  });

  locator.hover ??= vi.fn();
  locator.hover.mockImplementation(async (options: PointerOptions = {}) => {
    const box = await currentBox(locator);
    if (!box) return;
    const position = options.position ?? { x: box.width / 2, y: box.height / 2 };
    await call(mouse.move, box.x + position.x, box.y + position.y);
  });

  return locator;
}

/**
 * Makes every locator a mock page hands out {@link actionable} against that
 * page's own mouse. For mocks whose `page.locator` is a `vi.fn` returning
 * hand-rolled locators.
 */
export function actionablePage<T extends { locator: unknown; mouse: unknown }>(page: T): T {
  const locate = page.locator as Mock;
  const original = locate.getMockImplementation() as ((...args: unknown[]) => unknown) | undefined;
  if (!original) return page;
  locate.mockImplementation((...args: unknown[]) => {
    const locator = original(...args);
    return locator && typeof locator === 'object' && 'boundingBox' in locator
      ? actionable(locator as MockLocatorLike, page.mouse as MockMouse)
      : locator;
  });
  return page;
}
