import { selectedText } from './clicks';
import { actionTarget, eventPath, isRange, related, textFieldOf } from './dom';
import { type Steps, targetParams } from './steps';

/** Min pointer travel (px) before a press-drag-release counts as a drag, not a click. */
const DRAG_THRESHOLD = 10;

/** How far from an element's middle a press can be and still count as "on the element" (px). */
const NEAR_CENTER = 20;

interface Press {
  readonly x: number;
  readonly y: number;
  readonly el: Element;
  readonly path: readonly Element[];
  readonly nearCenter: boolean;
  readonly selected: string;
  /** Where the drag starts, worked out as it begins: it often moves the element. */
  from: Endpoint | null;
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
 * An endpoint is an element where there is one to name. A drag that starts and
 * ends on the same one (a slider, a canvas, a carousel) says nothing by naming
 * it twice: what matters there is where the pointer went, so that is recorded.
 */
export class Drags {
  readonly #steps: Steps;
  #press: Press | null = null;
  #native: { readonly el: Element; readonly from: Endpoint } | null = null;
  /** A drag just ended, and the click some widgets get on release is part of it. */
  #justDragged = false;

  constructor(steps: Steps) {
    this.#steps = steps;
  }

  /** The elements under the pointer when it was pressed, while it is. */
  get pressedPath(): readonly Element[] {
    return this.#press?.path ?? [];
  }

  /** Whether a click that follows belongs to the drag that just ended. */
  get justDragged(): boolean {
    return this.#justDragged;
  }

  pointerDown(event: PointerEvent): void {
    this.#justDragged = false;
    this.#press = null;
    const path = eventPath(event);
    const el = actionTarget(path);
    if (event.button !== 0 || !el) return;
    const box = el.getBoundingClientRect();
    const offCenter = Math.hypot(
      event.clientX - (box.left + box.width / 2),
      event.clientY - (box.top + box.height / 2),
    );
    this.#press = {
      x: event.clientX,
      y: event.clientY,
      el,
      path,
      nearCenter: offCenter <= NEAR_CENTER,
      selected: selectedText(),
      from: null,
      scrolled: false,
      changed: false,
    };
  }

  pointerMove(event: PointerEvent): void {
    const press = this.#press;
    if (!press || press.from || !isDrag(press, event)) return;
    press.from = this.#endpoint(press.el);
  }

  pointerUp(event: PointerEvent): void {
    const press = this.#press;
    this.#press = null;
    if (!press) return;
    if (isRange(press.el)) {
      // The browser turns the position into a value on press, not only on drag.
      if (press.changed) this.#recordRange(press.el, event);
      return;
    }
    if (!press.from || !isDrag(press, event) || press.scrolled) return;
    // The page itself, and dragging inside a field, which selects its text.
    if (press.el === document.documentElement || press.el === document.body) return;
    if (textFieldOf(press.el)) return;
    const selected = selectedText();
    if (selected !== '' && selected !== press.selected) return;
    this.#record(press.el, press.from, press, actionTarget(eventPath(event)), event);
  }

  pointerCancel(): void {
    this.#press = null;
  }

  /** The person scrolled `scroller` with the pointer down: its scrollbar, or an edge. */
  scrolled(scroller: Element | null): void {
    const press = this.#press;
    if (press && (scroller === null || press.path.includes(scroller))) press.scrolled = true;
  }

  /** A range input changed. Pressed with the pointer, that is a drag still going on. */
  rangeInput(el: Element): void {
    if (this.#press?.el === el) this.#press.changed = true;
  }

  dragStart(event: DragEvent): void {
    const [el] = eventPath(event);
    this.#native = el ? { el, from: this.#endpoint(el) } : null;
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

  #endpoint(el: Element): Endpoint {
    const { target, candidates } = targetParams(el);
    return { target: String(target), candidates: candidates as string[] };
  }

  #recordRange(range: HTMLInputElement, event: PointerEvent): void {
    this.#add(this.#endpoint(range), at(pointTarget(event.clientX, event.clientY)));
  }

  #record(
    el: Element,
    from: Endpoint,
    press: Press | null,
    toEl: Element | null,
    { clientX, clientY }: MouseEvent,
  ): void {
    if (toEl && !related(el, toEl)) {
      this.#add(from, this.#endpoint(toEl));
      return;
    }
    // Pressed away from its middle, the starting point matters as much: a line
    // on a canvas, a swipe across a carousel.
    const start = press && !press.nearCenter ? at(pointTarget(press.x, press.y), from) : from;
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

/** A point, with the selectors of an element to choose instead. */
const at = (target: string, instead?: Endpoint): Endpoint => ({
  target,
  candidates: [target, ...(instead?.candidates ?? [])],
});
