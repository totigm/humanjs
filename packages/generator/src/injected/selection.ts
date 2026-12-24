import { normalizeSpace } from './accessible-name';
import { type Steps, targetParams } from './steps';

const SETTLED_MS = 400;

/**
 * Text selection: capture a highlight (drag-select, triple-click, select-all)
 * as a selectText step. The target is the smallest element containing the
 * selection; if the highlight is that element's whole text we record a plain
 * selectText, otherwise we record the exact substring so replay re-selects
 * just it (`selectText(el, { text })`). (Input/textarea internal selection
 * lives off the document selection, so it isn't auto-captured.)
 */
export function watchSelection(steps: Steps): void {
  document.addEventListener('selectionchange', () => {
    // Debounce until the selection settles — a drag-select fires this per pixel.
    steps.later('selection', SETTLED_MS, () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
      const selectedRaw = selection.toString().trim();
      const selected = normalizeSpace(selectedRaw);
      if (!selected) return;
      const container = selection.getRangeAt(0).commonAncestorContainer;
      const el = container instanceof Element ? container : container.parentElement;
      if (!el || el === document.body || el === document.documentElement) return;
      const whole = normalizeSpace(el.textContent ?? '');
      if (!whole) return;
      // Whole-element highlight → plain selectText; partial → carry the text.
      const target = targetParams(el, { itself: true });
      const params = whole === selected ? target : { ...target, text: selectedRaw };
      steps.add({ type: 'selectText', params });
    });
  });
}
