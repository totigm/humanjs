import {
  actionTarget,
  eventPath,
  isFileInput,
  isInteractive,
  isPicker,
  isRange,
  isRendered,
  isToggle,
  textFieldOf,
} from './dom';
import { isOutOfReach, isOver, type Press, selectedText } from './press';
import { type Steps, targetParams } from './steps';

/**
 * Records clicks, and what a click changes: a checkbox, a radio, a list, a
 * file.
 *
 * A click is on what was pressed. The browser says otherwise when the page
 * reacts to the press: with a list open over the button, the click lands on the
 * page behind it, and with the pressed option gone there is no click at all.
 *
 * The browser also makes clicks of its own. Enter on a button, or in a form,
 * clicks it; a label clicks its control; a page's code can click anything.
 * Those come out of something already recorded, and replaying that makes them
 * again. And where a control holds the outcome, the outcome is the step: `check`
 * says more than a click on a box whose state nobody knows.
 */
export class Clicks {
  readonly #steps: Steps;
  /** Enter is down, and has been recorded as a key press. */
  #enterDown = false;
  /** What a click on a label is about to click in turn. */
  #labelled: Element | null = null;
  /** The toggle a click is about to change, until it has or has not. */
  #toggling: {
    readonly toggle: HTMLInputElement;
    readonly params: Record<string, unknown>;
  } | null = null;
  /** The press a click has not come of yet. */
  #press: Press | null = null;
  #selectedBefore = '';
  #lastClick: {
    readonly key: string;
    readonly el: Element;
    readonly params: Record<string, unknown>;
  } | null = null;

  constructor(steps: Steps) {
    this.#steps = steps;
  }

  pointerDown(press: Press | null): void {
    this.#enterDown = false;
    this.#press = press;
    this.#selectedBefore = press?.selected ?? selectedText();
  }

  /** The pointer went up where it went down. The click, if there is one, comes with that. */
  released(event: PointerEvent): void {
    // The click of a finger comes later, once it is clear that it was a tap.
    if (event.pointerType === 'touch') return;
    const press = this.#press;
    if (!press || isOwnStep(press.el) || !isOver(press, event)) return;
    this.#steps.later('press', 0, () => {
      if (this.#press === press && isOutOfReach(press)) {
        this.#clicked(press.el, press.params, event);
      }
    });
  }

  /** What was pressed is not going to be clicked. */
  notClicked(): void {
    this.#press = null;
  }

  keyDown(key: string): void {
    this.#enterDown = key === 'Enter';
    this.#press = null;
  }

  keyUp(): void {
    this.#enterDown = false;
  }

  click(event: MouseEvent): void {
    const path = eventPath(event);
    const el = actionTarget(path);
    if (!el || event.button !== 0) return;

    if (isFileInput(el)) {
      // Clicking a file input only opens the system's dialog, which nothing can
      // replay. When the page does it, so did the click on its styled button.
      if (!event.isTrusted) this.#steps.retractIfLast(this.#lastClick?.key);
      return;
    }
    if (!event.isTrusted) return;
    // A click with no pointer behind it. Space makes one too, and that press is
    // recorded as the click it makes.
    if (event.detail === 0 && this.#enterDown) return;
    if (el === this.#labelled) {
      this.#labelled = null;
      return;
    }

    const press = event.detail === 0 ? null : this.#press;
    this.#press = null;
    if (press && !path.includes(press.el) && isOver(press, event)) {
      if (!isOwnStep(press.el)) this.#clicked(press.el, press.params, event);
      return;
    }
    const found = press?.el === el ? press.params : null;

    const label = path.find((node): node is HTMLLabelElement => node instanceof HTMLLabelElement);
    const control = el === label ? labelledBy(label) : null;
    this.#labelled = control;
    // The second click comes before anything else can happen.
    if (control) {
      setTimeout(() => {
        this.#labelled = null;
      }, 0);
    }
    const subject = control ?? el;
    if (isToggle(subject)) {
      // Styled checkboxes hide the real one. Its label is what can be pointed
      // at, and checking a label checks its control.
      const target = isRendered(subject) ? subject : el;
      const params = (target === el && found) || targetParams(target);
      this.#toggling = { toggle: subject, params: { ...params, ...heldKeys(event) } };
      this.#steps.later('toggle', 0, () => this.#clickedInstead());
      return;
    }

    if (isOwnStep(subject) || isOwnStep(el)) return;

    // A double click on text selects a word of it, and may be for the page as
    // well. The first and the third click of three are only about the selection.
    if (!isInteractive(el) && event.detail !== 2 && this.#isSelecting()) {
      if (event.detail > 2) this.#steps.retractIfLast(this.#lastClick?.key);
      return;
    }
    this.#clicked(el, found ?? targetParams(el), event);
  }

  /** Record a click, or make the last one a double click when this is the other half of it. */
  #clicked(el: Element, target: Record<string, unknown>, event: MouseEvent): void {
    this.#press = null;
    // In a text, holding Shift selects up to the click, which the text will show.
    const params = textFieldOf(el) ? target : { ...target, ...heldKeys(event) };
    const first = this.#lastClick;
    if (event.detail === 2 && first?.el === el && this.#steps.isLast(first.key)) {
      this.#steps.put(first.key, { type: 'doubleClick', params: first.params });
      return;
    }
    // A click with a key held does something else than enter the field.
    const field = 'modifiers' in params ? null : textFieldOf(labelledBy(el) ?? el);
    this.#lastClick = { key: this.#steps.add({ type: 'click', params }, field), el, params };
  }

  /**
   * A checkbox was clicked and did not change: the page refused, or it was a
   * radio already chosen. The click is all there is to record.
   */
  #clickedInstead(): void {
    const toggling = this.#toggling;
    this.#toggling = null;
    if (toggling) this.#steps.add({ type: 'click', params: toggling.params });
  }

  /** Whether this click ends a drag over text, or is part of a double or triple click on it. */
  #isSelecting(): boolean {
    const selected = selectedText();
    return selected !== '' && selected !== this.#selectedBefore;
  }

  /** A control changed. Returns whether it was one of those this records. */
  input(el: Element | null, event: Event): boolean {
    if (isFileInput(el)) {
      // The path is not visible to a page, and the names alone do not find the
      // files, so this step waits for the user to complete it.
      const names = Array.from(el.files ?? [], (file) => file.name);
      if (names.length > 0) {
        this.#steps.add({ type: 'upload', params: { ...targetParams(el), names } });
      }
      return true;
    }
    if (!event.isTrusted) return isToggle(el) || el instanceof HTMLSelectElement;
    if (isToggle(el)) {
      this.#toggled(el);
      return true;
    }
    if (el instanceof HTMLSelectElement) {
      const values = Array.from(el.selectedOptions, (option) => option.value);
      // Arrow keys, or Ctrl+clicks in a list, choose in several goes.
      const previous = this.#steps.lastKeyFor(el);
      const action = { type: 'selectOption', params: { ...targetParams(el), values } };
      if (previous) this.#steps.put(previous, action, el);
      else this.#steps.add(action, el);
      return true;
    }
    return false;
  }

  #toggled(toggle: HTMLInputElement): void {
    const clicked = this.#toggling?.toggle === toggle ? this.#toggling.params : null;
    this.#toggling = null;
    this.#steps.cancel('toggle');
    this.#steps.add({
      type: toggle.checked ? 'check' : 'uncheck',
      params: clicked ?? targetParams(toggle),
    });
  }
}

/** What a click on `el` clicks in turn, when that is a label. */
const labelledBy = (el: Element): Element | null =>
  el instanceof HTMLLabelElement ? el.control : null;

/** Controls that a click changes, or opens something of the browser's own on: the change is the step. */
const isOwnStep = (el: Element): boolean =>
  isFileInput(el) ||
  isPicker(el) ||
  isRange(el) ||
  isToggle(el) ||
  el instanceof HTMLSelectElement ||
  el instanceof HTMLOptionElement;

/** The keys held during a click, as a param of its step. */
function heldKeys(event: MouseEvent): { readonly modifiers?: readonly string[] } {
  const modifiers = [
    ...(event.metaKey || event.ctrlKey ? ['Mod'] : []),
    ...(event.shiftKey ? ['Shift'] : []),
    ...(event.altKey ? ['Alt'] : []),
  ];
  return modifiers.length > 0 ? { modifiers } : {};
}
