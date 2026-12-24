/// <reference lib="dom" />

/** What typing into an element comes down to, once it has been entered. */
export interface EnteredField {
  /** The `type` of an `<input>`, and empty for anything else. */
  readonly type: string;
  /** It is a field that takes no text for now. */
  readonly isReadOnly: boolean;
  /** Keys reach it. */
  readonly hasFocus: boolean;
  /** It is one part of an editor, like a paragraph, and not all of it. */
  readonly isEditorPart: boolean;
  /** It holds no text. */
  readonly isEmpty: boolean;
}

/**
 * Goes with the click that enters a field to type into it, on both sides.
 *
 * `'press'`, before the click: sees to it that the text goes after what the
 * field already holds. A click leaves the caret wherever it fell. On a field
 * whose text reaches the middle, where a click lands, that is somewhere inside
 * the text, and where exactly depends on the seed. A person who adds to a field
 * puts it at the end, so it goes there as part of the press, right after the
 * browser has placed it. The page has the last word: one that selects the
 * content of a field when it is entered, or an input mask that moves the caret
 * to the first blank, still does.
 *
 * `'pressed'`, after it: sees to it that the keys go to the field.
 *
 * The element does not have to be the field itself. A label stands for its
 * control, and a paragraph for the editor it is in, whose text it is a part of.
 *
 * Runs in the browser via `locator.evaluate`, so it has to be self-contained.
 */
export function enterField(el: Element, when: 'press' | 'pressed'): EnteredField {
  type TextField = HTMLInputElement | HTMLTextAreaElement;
  const isTextField = (node: unknown): node is TextField =>
    /^(input|textarea)$/.test((node as Element | null)?.localName ?? '');

  // Where the text goes.
  const text = el.localName === 'label' ? ((el as HTMLLabelElement).control ?? el) : el;
  // What has the focus while it does. The parts of an editor cannot have it.
  let holder: Element = text;
  while (
    !isTextField(text) &&
    (holder as HTMLElement).isContentEditable &&
    holder.parentElement?.isContentEditable === true
  ) {
    holder = holder.parentElement;
  }

  const hasFocus = (): boolean => {
    let node: Node | null = el.ownerDocument.activeElement;
    while ((node as Element | null)?.shadowRoot?.activeElement) {
      node = (node as Element).shadowRoot?.activeElement ?? null;
    }
    for (; node; node = node.parentNode ?? (node as ShadowRoot).host ?? null) {
      if (node === holder) return true;
    }
    return false;
  };
  const entered = (): EnteredField => ({
    type: text.localName === 'input' ? (text as HTMLInputElement).type : '',
    isReadOnly: isTextField(text) && text.readOnly,
    hasFocus: hasFocus(),
    isEditorPart:
      (text as HTMLElement).isContentEditable &&
      Boolean(text.parentElement?.closest('[contenteditable]:not([contenteditable="false"])')),
    isEmpty: (isTextField(text) ? text.value : text.textContent) === '',
  });

  const view = el.ownerDocument.defaultView;
  const selection = view?.getSelection();
  if (!view || !selection) return entered();

  const caret = ((): { isSelected: () => boolean; toEnd: () => void } | undefined => {
    if (isTextField(text)) {
      if (text.value === '') return undefined;
      if (text.selectionStart !== null) {
        return {
          isSelected: () => text.selectionStart !== text.selectionEnd,
          toEnd: () => text.setSelectionRange(text.value.length, text.value.length),
        };
      }
      // Fields that hold text but keep their selection to themselves. The ones
      // left (dates, colors, checkboxes) have no caret.
      if (!/^(email|number)$/.test(text.type)) return undefined;
      const isActive = () => (text.getRootNode() as Document | ShadowRoot).activeElement === text;
      return {
        isSelected: () => isActive() && selection.toString() !== '',
        // They have a single line, whose end is the end of the field.
        // `documentboundary` says it better, and not every browser has it.
        toEnd: () => {
          if (isActive()) selection.modify('move', 'forward', 'lineboundary');
        },
      };
    }
    if (!(text as HTMLElement).isContentEditable) return undefined;
    // With nothing in it an editor has one place for a caret. In part of one,
    // that place still has to be told from the rest.
    if (!text.textContent && holder === text) return undefined;
    return {
      isSelected: () => selection.toString() !== '' && text.contains(selection.anchorNode),
      toEnd: () => {
        const range = el.ownerDocument.createRange();
        range.selectNodeContents(text);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
      },
    };
  })();

  if (when === 'pressed') {
    // A page can keep a click from moving the focus. Where the element is not
    // what holds it, there is no asking for it from outside.
    if (holder !== el && !hasFocus()) (holder as HTMLElement).focus();
    return entered();
  }

  if (!caret) return entered();
  // What an earlier action left selected. A click clears that; it is not
  // something the page did on being entered, which is what is respected below.
  if (caret.isSelected()) caret.toEnd();

  view.addEventListener(
    'mousedown',
    (event) => {
      // The click this was meant for may never have come, because something
      // covered the field. What is pressed now is then something else.
      const path = event.composedPath();
      if (!path.includes(el)) return;

      let isPlaced = false;
      const place = () => {
        if (isPlaced) return;
        isPlaced = true;
        if (!caret.isSelected()) caret.toEnd();
      };
      if (!path.includes(text)) {
        // On its label. The field gets the focus when the click is over, with
        // the caret it had last or with all of it selected: that depends on
        // the browser. Nothing of the page has run by then.
        if (hasFocus()) caret.toEnd();
        else text.addEventListener('focus', caret.toEnd, { capture: true, once: true });
        return;
      }
      // The browser places the caret when the handlers of this event are done,
      // so not yet. A timer set now comes before any the page sets on focus,
      // and the release of the button is the latest it can be.
      view.setTimeout(place);
      view.addEventListener('mouseup', place, { capture: true, once: true });
    },
    { capture: true, once: true },
  );
  return entered();
}
