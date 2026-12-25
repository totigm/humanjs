import { actionTarget, eventPath, isInteractive, isRange, related, textFieldOf } from './dom';
import { isOver, type Press, selectedText, stayedPut } from './press';
import { type Steps, targetParams } from './steps';

/** Min pointer travel (px) before a press-drag-release counts as a drag, not a click. */
const DRAG_THRESHOLD = 10;

/** How far from an element's middle a press can be and still count as "on the element" (px). */
const NEAR_CENTER = 20;

/** What has come of a press so far. */
interface Pressed {
  readonly press: Press;
  /** It went further than a click does. */
  moved: boolean;
  scrolled: boolean;
  /** For a range input: it changed while pressed. */
  changed: boolean;
}

interface Endpoint {
  readonly target: string;
  readonly candidates: readonly string[];
}

/** A coordinate as a timeline target. */
const pointTarget = (x: number, y: number): string => {
  const round = (value: number): number => Math.round(value * 100) / 100;
  return `point(${round(x)}, ${round(y)})`;
};

/**
 * Records drags: HTML drag and drop, the ones pages build out of pointer
 * events, and range inputs.
 *
 * A hand is not still, so going a few pixels over a button and letting go on it
 * is a click on it all the same, as it is to the browser.
 *
 * An endpoint is an element where there is one to name. A drag that starts and
 * ends on the same one (a slider, a canvas, a carousel) says nothing by naming
 * it twice: what matters there is where the pointer went, so that is recorded.
 */
export class Drags {
  readonly #steps: Steps;
  #pressed: Pressed | null = null;
  #native: { readonly el: Element; readonly from: Endpoint } | null = null;
  /** A drag just ended, and the click some widgets get on release is part of it. */
  #justDragged = false;

  constructor(steps: Steps) {
    this.#steps = steps;
  }

  /** The elements under the pointer when it was pressed, while it is. */
  get pressedPath(): readonly Element[] {
    return this.#pressed?.press.path ?? [];
  }

  /** Whether a click that follows belongs to the drag that just ended. */
  get justDragged(): boolean {
    return this.#justDragged;
  }

  pointerDown(press: Press | null): void {
    this.#justDragged = false;
    this.#pressed = press && { press, moved: false, scrolled: false, changed: false };
  }

  pointerMove(event: PointerEvent): void {
    const pressed = this.#pressed;
    if (pressed && isDrag(pressed.press, event)) pressed.moved = true;
  }

  /** The pointer went up. Returns whether that was the end of a drag, or of a scroll. */
  pointerUp(event: PointerEvent): boolean {
    const pressed = this.#pressed;
    this.#pressed = null;
    if (!pressed) return false;
    const { press, moved, scrolled, changed } = pressed;
    if (isRange(press.el)) {
      // The browser turns the position into a value on press, not only on drag.
      if (changed) this.#recordRange(press, event);
      return true;
    }
    if (scrolled) return true;
    if (!moved || !isDrag(press, event) || isClick(press, event)) return false;
    // The page itself, and dragging inside a field, which selects its text.
    if (press.el === document.documentElement || press.el === document.body) return true;
    if (textFieldOf(press.el)) return true;
    const selected = selectedText();
    if (selected !== '' && selected !== press.selected) return true;
    const from = endpointOf(press.params);
    this.#record(press.el, from, press, actionTarget(eventPath(event)), event);
    return true;
  }

  pointerCancel(): void {
    this.#pressed = null;
  }

  /** The person scrolled `scroller` with the pointer down: its scrollbar, or an edge. */
  scrolled(scroller: Element | null): void {
    const pressed = this.#pressed;
    if (pressed && (scroller === null || pressed.press.path.includes(scroller))) {
      pressed.scrolled = true;
    }
  }

  /** A range input changed. Pressed with the pointer, that is a drag still going on. */
  rangeInput(el: Element): void {
    if (this.#pressed?.press.el === el) this.#pressed.changed = true;
  }

  dragStart(event: DragEvent): void {
    const [el] = eventPath(event);
    this.#native = el ? { el, from: endpointOf(targetParams(el)) } : null;
  }

  drop(event: DragEvent): void {
    const native = this.#native;
    this.#native = null;
    if (!native) return;
    this.#record(native.el, native.from, null, actionTarget(eventPath(event)), event);
  }

  dragEnd(): void {
    this.#native = null;
  }

  #recordRange({ params }: Press, event: PointerEvent): void {
    this.#add(endpointOf(params), at(pointTarget(event.clientX, event.clientY)));
  }

  #record(
    el: Element,
    from: Endpoint,
    press: Press | null,
    toEl: Element | null,
    { clientX, clientY }: MouseEvent,
  ): void {
    if (toEl && !related(el, toEl)) {
      this.#add(from, endpointOf(targetParams(toEl)));
      return;
    }
    // Pressed away from its middle, the starting point matters as much: a line
    // on a canvas, a swipe across a carousel.
    const start = press && !isNearCenter(press) ? at(pointTarget(press.x, press.y), from) : from;
    this.#add(start, at(pointTarget(clientX, clientY), from));
  }

  #add(from: Endpoint, to: Endpoint): void {
    this.#steps.add({
      type: 'drag',
      params: {
        from: from.target,
        to: to.target,
        fromCandidates: from.candidates,
        toCandidates: to.candidates,
      },
    });
    this.#justDragged = true;
    // The click, if there is one, comes with the release.
    setTimeout(() => {
      this.#justDragged = false;
    }, 0);
  }
}

const isDrag = (press: Press, event: PointerEvent): boolean =>
  Math.hypot(event.clientX - press.x, event.clientY - press.y) >= DRAG_THRESHOLD;

/**
 * Whether the pointer moved over a button or the like and let go of it where it
 * was, which is a click. A slider is there to be moved, and says so.
 */
const isClick = (press: Press, event: PointerEvent): boolean =>
  isInteractive(press.el) &&
  press.el.getAttribute('role') !== 'slider' &&
  isOver(press, event) &&
  stayedPut(press);

const isNearCenter = ({ x, y, box }: Press): boolean =>
  Math.hypot(x - (box.left + box.width / 2), y - (box.top + box.height / 2)) <= NEAR_CENTER;

const endpointOf = ({ target, candidates }: Record<string, unknown>): Endpoint => ({
  target: String(target),
  candidates: candidates as string[],
});

/** A point, with the selectors of an element to choose instead. */
const at = (target: string, instead?: Endpoint): Endpoint => ({
  target,
  candidates: [target, ...(instead?.candidates ?? [])],
});
