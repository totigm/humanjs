/// <reference lib="dom" />

/**
 * Makes text that is about to be typed or pasted go after what the field
 * already holds.
 *
 * A click leaves the caret wherever it fell. On a field whose text reaches the
 * middle, where a click lands, that is somewhere inside the text, and where
 * exactly depends on the seed. Focusing without a click leaves it at the start.
 * A person who adds to a field puts it at the end.
 *
 * With `onPress` the caret goes there as part of the next press of the mouse,
 * right after the browser has placed it. Otherwise the field is focused here.
 * Either way the page has the last word: one that selects the content of a
 * field when it is entered, or an input mask that moves the caret to the first
 * blank, still does.
 *
 * Runs in the browser via `locator.evaluate`, so it has to be self-contained.
 */
export function caretToEnd(el: Element, onPress: boolean): void {
  const view = el.ownerDocument.defaultView;
  const selection = view?.getSelection();
  if (!view || !selection) return;

  const field = 'selectionStart' in el ? (el as HTMLInputElement | HTMLTextAreaElement) : undefined;
  if (field ? field.value === '' : !(el as HTMLElement).isContentEditable || !el.textContent) {
    return;
  }
  // Fields that hold text but keep their selection to themselves. The ones left
  // (dates, colors, checkboxes) have no caret to speak of.
  const isOpaque = field !== undefined && field.selectionStart === null;
  if (isOpaque && !/^(email|number)$/.test(field.type)) return;

  const isActive = () => (el.getRootNode() as Document | ShadowRoot).activeElement === el;
  const isSelected = (): boolean => {
    if (field && !isOpaque) return field.selectionStart !== field.selectionEnd;
    if (selection.toString() === '') return false;
    return field ? isActive() : el.contains(selection.anchorNode);
  };
  const toEnd = (): void => {
    if (field && !isOpaque) {
      field.setSelectionRange(field.value.length, field.value.length);
    } else if (field) {
      if (isActive()) selection.modify('move', 'forward', 'documentboundary');
    } else {
      const range = el.ownerDocument.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  };

  // What an earlier action left selected. A click clears that; it is not
  // something the page did on being entered, which is what is respected below.
  if (isSelected()) toEnd();

  if (!onPress) {
    (el as HTMLElement).focus();
    if (!isSelected()) toEnd();
    return;
  }

  const once = { capture: true, once: true } as const;
  view.addEventListener(
    'mousedown',
    () => {
      let isPlaced = false;
      const place = () => {
        if (isPlaced) return;
        isPlaced = true;
        if (!isSelected()) toEnd();
      };
      // The browser places the caret when the handlers of this event are done,
      // so not yet. A timer set now comes before any the page sets on focus,
      // and the release of the button is the latest it can be.
      view.setTimeout(place);
      view.addEventListener('mouseup', place, once);
    },
    once,
  );
}
