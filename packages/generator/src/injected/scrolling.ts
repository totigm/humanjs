import { eventPath } from './dom';
import { type Steps, targetParams } from './steps';

const SETTLED_MS = 300;
/** A scroll this soon after a call to a scroll API is the call's. */
const PROGRAMMATIC_MS = 150;
/** A scroll this soon after a key or typed text is the key's, or the caret's. */
const KEYBOARD_MS = 600;
/** A wheel or a touch goes on scrolling for a moment after its last event. */
const MOMENTUM_MS = 1_000;

interface Position {
  readonly x: number;
  readonly y: number;
}

/**
 * Records where the person scrolled to, on the page and inside its panels.
 *
 * Pages scroll themselves too: restoring a position, following a chat. Those
 * are reproduced by whatever caused them. On the page, a scroll counts as the
 * person's unless it comes right after a scroll call or a scroll key, which
 * keeps the ones made by dragging the scrollbar. It also keeps those the browser
 * makes, going to an anchor or to a field that gets the focus: they look the
 * same from here, and replaying one goes to where the page already is.
 *
 * Inside a panel it takes a wheel, a touch or a press on that panel, since
 * panels move for many more reasons.
 *
 * With the wheel turning, a scroll is the person's whoever makes it. Pages that
 * smooth the wheel keep it from the browser and scroll in its place.
 */
export class Scrolling {
  readonly #steps: Steps;
  /** Where each scroller was when it last came to rest; everything starts at 0. */
  readonly #rested = new WeakMap<Element | Document, Position>();
  readonly #names = new WeakMap<object, string>();
  /** Shadow roots listened to: a scroll inside one is not heard outside. */
  readonly #inside = new WeakSet<Node>();
  readonly #listener: (event: Event) => void;
  #count = 0;
  #programmaticAt = 0;
  #keyAt = 0;
  #gesture: { readonly path: readonly Element[]; readonly at: number } | null = null;

  /** `listener` hears of every scroll, and is expected to call {@link scroll}. */
  constructor(steps: Steps, listener: (event: Event) => void) {
    this.#steps = steps;
    this.#listener = listener;
    this.#listen(window);
    markProgrammaticScrolls(() => {
      this.#programmaticAt = Date.now();
    });
  }

  /** A key that scrolls was pressed, or text was typed. */
  keyboard(): void {
    this.#keyAt = Date.now();
  }

  /** A wheel turned or a finger moved. */
  gesture(event: Event): void {
    this.#gesture = { path: eventPath(event), at: Date.now() };
    this.#lookInside(event);
  }

  /** The person went on to something else. What scrolls after that is not the wheel's. */
  endGesture(): void {
    this.#gesture = null;
  }

  /** The pointer went down: maybe on the scrollbar of a panel in a web component. */
  pointerDown(event: Event): void {
    this.endGesture();
    this.#lookInside(event);
  }

  #lookInside(event: Event): void {
    for (const node of event.composedPath()) {
      if (!(node instanceof ShadowRoot) || this.#inside.has(node)) continue;
      this.#inside.add(node);
      this.#listen(node);
    }
  }

  #listen(target: EventTarget): void {
    target.addEventListener('scroll', this.#listener, { capture: true, passive: true });
  }

  /** Something scrolled. Returns the scroller when it was the person, or undefined. */
  scroll(event: Event, pressedPath: readonly Element[]): Element | null | undefined {
    const now = Date.now();
    // Scrolling the page is reported on the document.
    const panel = event.target instanceof Element ? event.target : null;
    const { target } = event;
    if (!(target instanceof Element || target instanceof Document)) return undefined;

    const gesture = this.#gesture;
    const wheeled =
      gesture !== null &&
      now - gesture.at < MOMENTUM_MS &&
      (panel === null || gesture.path.includes(panel));
    const isGoingOn = this.#steps.isWaiting(this.#nameOf(target));
    const byHand = panel === null || wheeled || isGoingOn || pressedPath.includes(panel);
    const byKeyboard = now - this.#keyAt < KEYBOARD_MS && !(wheeled && gesture.at > this.#keyAt);
    const byPage = !wheeled && !isGoingOn && now - this.#programmaticAt < PROGRAMMATIC_MS;

    if (byHand && !byKeyboard && !byPage) {
      this.#steps.later(this.#nameOf(target), SETTLED_MS, () => this.#settled(target));
      return panel;
    }
    // Moved by something else, so this is where the person's next scroll starts.
    this.#rested.set(target, positionOf(target));
    return undefined;
  }

  #settled(target: Element | Document): void {
    const from = this.#rested.get(target) ?? { x: 0, y: 0 };
    const to = positionOf(target);
    this.#rested.set(target, to);
    if (!target.isConnected) return;
    const within =
      target instanceof Element ? { within: targetParams(target, { itself: true }).target } : {};
    if (to.y !== from.y) {
      this.#steps.add({ type: 'scroll', params: { target: `to:${to.y}`, ...within } });
    }
    if (to.x !== from.x) {
      this.#steps.add({ type: 'scroll', params: { target: `to:${to.x}`, axis: 'x', ...within } });
    }
  }

  #nameOf(target: object): string {
    let name = this.#names.get(target);
    if (name === undefined) {
      this.#count += 1;
      name = `scroll-${this.#count}`;
      this.#names.set(target, name);
    }
    return name;
  }
}

function positionOf(target: Element | Document): Position {
  if (target instanceof Element) {
    return { x: Math.round(target.scrollLeft), y: Math.round(target.scrollTop) };
  }
  return { x: Math.round(window.scrollX), y: Math.round(window.scrollY) };
}

/**
 * Patch the page's programmatic scroll APIs so each call runs `mark()`. Every
 * wrapper calls through to the original, so page behavior is unchanged.
 */
function markProgrammaticScrolls(mark: () => void): void {
  type AnyFn = (...args: unknown[]) => unknown;
  const wrapMethod = (holder: Record<string, unknown>, name: string): void => {
    const original = holder[name];
    if (typeof original !== 'function') return;
    holder[name] = function (this: unknown, ...args: unknown[]) {
      mark();
      return (original as AnyFn).apply(this, args);
    };
  };

  // `as unknown as Record`: we index these built-ins by scroll-method name.
  const win = window as unknown as Record<string, unknown>;
  const elementProto = Element.prototype as unknown as Record<string, unknown>;
  for (const name of ['scroll', 'scrollTo', 'scrollBy']) wrapMethod(win, name);
  for (const name of ['scroll', 'scrollTo', 'scrollBy', 'scrollIntoView'])
    wrapMethod(elementProto, name);

  for (const prop of ['scrollTop', 'scrollLeft'] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, prop);
    if (!descriptor?.configurable || typeof descriptor.set !== 'function') continue;
    const originalSet = descriptor.set;
    Object.defineProperty(Element.prototype, prop, {
      ...descriptor,
      set(this: Element, value: number) {
        mark();
        originalSet.call(this, value);
      },
    });
  }
}
