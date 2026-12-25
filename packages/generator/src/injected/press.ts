import { actionTarget, contains, eventPath } from './dom';
import { targetParams } from './steps';

/** The text selected in the page, outside of any field. */
export const selectedText = (): string => window.getSelection()?.toString() ?? '';

/**
 * The pointer going down on something, as the page was before it heard.
 *
 * Many widgets act on the press and not on the click: they open a list over
 * the page, or take the option away. What was pressed, and how to find it, has
 * to be known by then.
 */
export interface Press {
  readonly x: number;
  readonly y: number;
  readonly el: Element;
  /** Everything under the pointer, innermost first. */
  readonly path: readonly Element[];
  readonly params: Record<string, unknown>;
  /** Where `el`, and the innermost element, were. */
  readonly box: DOMRect;
  readonly innerBox: DOMRect;
  /** The text that was selected already. */
  readonly selected: string;
}

/** The press this event starts, or null when it is not one of the main button on something. */
export function pressOf(event: PointerEvent): Press | null {
  const path = eventPath(event);
  const [inner] = path;
  const el = actionTarget(path);
  if (event.button !== 0 || !el || !inner) return null;
  return {
    x: event.clientX,
    y: event.clientY,
    el,
    path,
    params: targetParams(el),
    box: el.getBoundingClientRect(),
    innerBox: inner.getBoundingClientRect(),
    selected: selectedText(),
  };
}

/** Whether the pointer is still where the pressed element was. */
export const isOver = ({ box }: Press, { clientX, clientY }: MouseEvent): boolean =>
  clientX >= box.left && clientX <= box.right && clientY >= box.top && clientY <= box.bottom;

/** A button can shrink or sink under the pointer. What is dragged goes with it. */
const PRESSED_IN = 5;

/** Whether what was pressed is where it was: nothing was dragged. */
export function stayedPut({ el, path, box, innerBox }: Press): boolean {
  const isAt = (at: DOMRect, was: DOMRect): boolean =>
    Math.hypot(
      at.x + at.width / 2 - (was.x + was.width / 2),
      at.y + at.height / 2 - (was.y + was.height / 2),
    ) < PRESSED_IN;
  const [inner] = path;
  return (
    isAt(el.getBoundingClientRect(), box) &&
    (!inner || isAt(inner.getBoundingClientRect(), innerBox))
  );
}

/** Whether the page took the pressed element away, or put something over it. */
export function isOutOfReach({ el, x, y }: Press): boolean {
  let hit = document.elementFromPoint(x, y);
  while (hit?.shadowRoot) {
    const inside: Element | null = hit.shadowRoot.elementFromPoint(x, y);
    if (!inside || inside === hit) break;
    hit = inside;
  }
  return hit === null || !contains(el, hit);
}
