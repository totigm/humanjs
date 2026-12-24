import type { CapturedAction } from '../capture/types';
import { isInputOrArea, isPicker, textFieldOf, textOf } from './dom';
import type { SensitiveFields } from './sensitive';
import { type Steps, targetParams } from './steps';

const IDLE_MS = 500;

/** One uninterrupted edit of one field. */
interface Edit {
  readonly field: HTMLElement;
  readonly params: Record<string, unknown>;
  readonly key: string;
  /** The field held text before the edit, so replaying it starts by clearing. */
  readonly startsWithText: boolean;
  type: 'type' | 'paste';
  /** The lines the person started with Enter alone. */
  enters: number;
  value: string;
  /** What the field held once the page had seen the text, or null until then. */
  after: string | null;
  masked: boolean;
  /** The click that entered the field, which this edit stands for. */
  click: CapturedAction | null;
  cleared: boolean;
  sent: boolean;
  /** Changed since it was last sent. */
  dirty: boolean;
}

/**
 * Turns what happens in a field into one step holding what the field ended up
 * with.
 *
 * Recording keystrokes would mean replaying corrections, selections, undo and
 * autocomplete, and any pause would split them. The value the person left is
 * what a test needs. The step goes out once they pause and changes as they go
 * on, until something else happens; coming back to the field after that is
 * another edit. So is going on after the page has emptied it, as one does that
 * makes a tag of each word.
 *
 * The click that entered the field is part of the edit, which makes it again. It
 * is a step of its own only where nothing was typed in the end.
 *
 * Replaying it types the value, in which a tab and a line break are keys: Tab
 * leaves the field, and Enter sends the message in a chat. A value with one the
 * person did not make with that key is recorded as a paste, which puts the
 * text there and presses nothing.
 */
export class Typing {
  readonly #steps: Steps;
  readonly #sensitive: SensitiveFields;
  /** What each field held when it was last looked at, for edits that start from it. */
  readonly #known = new WeakMap<HTMLElement, string>();
  /** How to find the field about to change, as it is before it does. */
  #next: { readonly field: HTMLElement; readonly params: Record<string, unknown> } | null = null;
  #edit: Edit | null = null;
  /** How many times text changed, to tell whether it did in between. */
  #inputs = 0;
  /** Enter was pressed, and nothing held with it. */
  #plainEnter = false;

  constructor(steps: Steps, sensitive: SensitiveFields) {
    this.#steps = steps;
    this.#sensitive = sensitive;
  }

  /** Remember what a field holds before the person changes it. */
  look(target: Element | null): void {
    const field = fieldOf(target);
    if (!field || this.#edit?.field === field) return;
    this.#known.set(field, textOf(field));
    // A field that is a password now stays one after a "show password" toggle.
    if (isInputOrArea(field)) this.#sensitive.has(field);
  }

  /** The person is about to change a field: the page still looks as it will on replay. */
  before(target: Element | null): void {
    const field = fieldOf(target);
    if (!field) return;
    if (this.#edit?.field === field) {
      if (this.#edit.value === '' || !isEmpty(field)) return;
      this.close();
    }
    this.look(field);
    this.#next = { field, params: targetParams(field) };
  }

  /** The person changed a field. */
  input(target: Element | null, inputType: string): void {
    const field = fieldOf(target);
    if (!field) return;
    this.#inputs += 1;
    this.#changed(field, inputType === 'insertFromPaste' || inputType === 'insertFromDrop');
    if (isLineBreak(inputType)) this.#startedLine();
  }

  /** Enter was pressed in a field, `plain` when nothing was held with it. */
  enter(plain: boolean): void {
    this.#plainEnter = plain;
  }

  /** The page started a line in its editor itself, for an Enter it kept from the browser. */
  line(field: HTMLElement): void {
    this.#inputs += 1;
    this.#changed(field, false);
    this.#startedLine();
  }

  #startedLine(): void {
    if (this.#edit && this.#plainEnter) this.#edit.enters += 1;
  }

  /**
   * The person pasted. Editors that handle this themselves change the field
   * without an input event, so look again once they have.
   */
  paste(target: Element | null): void {
    const field = fieldOf(target);
    if (!field) return;
    const before = textOf(field);
    const inputs = this.#inputs;
    this.#steps.later('paste', 0, () => {
      if (this.#inputs !== inputs || textOf(field) === before) return;
      this.#known.set(field, before);
      this.#changed(field, true);
    });
  }

  #changed(field: HTMLElement, pasted: boolean): void {
    if (this.#edit?.field !== field) this.#open(field, pasted);
    const edit = this.#edit;
    if (!edit) return;
    edit.value = textOf(field);
    edit.masked = isInputOrArea(field) && this.#sensitive.has(field);
    if (!pasted) edit.type = 'type';
    edit.dirty = true;
    // The page answers the same event, after this listener.
    edit.after = null;
    setTimeout(() => this.settle(), 0);
    this.#steps.later('typing', IDLE_MS, () => this.send());
  }

  #open(field: HTMLElement, pasted: boolean): void {
    // Whatever is waiting comes from before this edit, and may belong to the last one.
    this.#steps.flush();
    this.close();
    const found = this.#next?.field === field ? this.#next.params : targetParams(field);
    this.#edit = {
      field,
      params: found,
      key: this.#steps.newKey(),
      startsWithText: !isPicker(field) && this.#before(field) !== '',
      type: pasted ? 'paste' : 'type',
      enters: 0,
      value: '',
      after: null,
      masked: false,
      click: null,
      cleared: false,
      sent: false,
      dirty: false,
    };
  }

  #before(field: HTMLElement): string {
    const known = this.#known.get(field);
    if (known !== undefined) return known;
    // Filled in by the browser without the field ever having the focus.
    return isInputOrArea(field) ? field.defaultValue : '';
  }

  /**
   * The page has had its turn with the text. Read what it left before the next
   * thing the person does, which may well empty the field.
   */
  settle(): void {
    const edit = this.#edit;
    if (edit?.after === null && isInputOrArea(edit.field)) edit.after = edit.field.value;
  }

  /** Send the edit as it stands. */
  send(): void {
    this.settle();
    this.#steps.cancel('typing');
    const edit = this.#edit;
    if (!edit?.dirty) return;
    edit.dirty = false;
    const { field, params, key, type, value, after } = edit;
    // Asked again: the page may have made it a password since.
    const masked = edit.masked || (isInputOrArea(field) && this.#sensitive.has(field));
    const clears = edit.startsWithText && !edit.cleared;
    if (clears || (value !== '' && !edit.sent)) {
      // Replaying the edit clicks the field. A click before it would be the
      // second, which closes the list that the first one opened.
      edit.click = this.#steps.takeClickOn(field) ?? edit.click;
    }
    if (clears) {
      edit.cleared = true;
      this.#steps.put(this.#steps.newKey(), { type: 'clear', params });
    }
    if (value !== '') {
      // An editable element has no value to assert, and in a field that had
      // text, where the new text lands varies.
      const asserts = isInputOrArea(field) && !isPicker(field) && !edit.startsWithText;
      const values = {
        inputValue: value,
        ...(asserts && after !== null ? { fieldValue: after } : {}),
      };
      const isTypable = !value.includes('\t') && value.split('\n').length - 1 <= edit.enters;
      const action = isTypable ? type : 'paste';
      this.#steps.put(key, { type: action, params, ...(masked ? {} : values) }, field);
      edit.sent = true;
    } else if (edit.sent) {
      this.#steps.retract(key);
      edit.sent = false;
      if (edit.click && !edit.cleared) {
        this.#steps.put(this.#steps.newKey(), edit.click, field);
      }
    }
  }

  /** Another step is about to be recorded: this edit is over. */
  close(): void {
    const edit = this.#edit;
    if (!edit) return;
    this.send();
    this.#known.set(edit.field, edit.value);
    this.#edit = null;
  }
}

/** Whether an `inputType` is what Enter does in a text, alone or with Shift. */
export const isLineBreak = (inputType: string): boolean =>
  inputType === 'insertLineBreak' || inputType === 'insertParagraph';

const isEmpty = (field: HTMLElement): boolean =>
  (isInputOrArea(field) ? field.value : field.textContent) === '';

const fieldOf = (target: Element | null): HTMLElement | null =>
  isPicker(target) ? target : textFieldOf(target);
