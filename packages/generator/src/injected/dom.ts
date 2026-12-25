/**
 * Reading the page the way Playwright does: open shadow roots are part of it.
 *
 * A listener on the document sees an event from a web component with the
 * component as its target. The element the person touched is the first entry of
 * the event's path, and finding it again means looking inside the component.
 */

/** The elements an event went through, innermost first. */
export function eventPath(event: Event): Element[] {
  return event.composedPath().filter((node): node is Element => node instanceof Element);
}

/** The element the event really happened on. */
export function eventElement(event: Event): Element | null {
  const [target] = event.composedPath();
  return target instanceof Element ? target : null;
}

/** The parent, crossing from the top of a shadow tree to its host. */
export function parentOf(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

/** Whether `inner` is `outer`, or inside it. */
export function contains(outer: Element, inner: Element): boolean {
  for (let el: Element | null = inner; el; el = parentOf(el)) if (el === outer) return true;
  return false;
}

/** Whether one of the two is inside the other, or both are the same element. */
export const related = (a: Element, b: Element): boolean => contains(a, b) || contains(b, a);

/** `scope` and every open shadow root below it, in the order Playwright visits them. */
export function searchRoots(scope: ParentNode): ParentNode[] {
  const roots: ParentNode[] = [];
  const visit = (root: ParentNode): void => {
    roots.push(root);
    if (root instanceof Element && root.shadowRoot) visit(root.shadowRoot);
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot);
  };
  visit(scope);
  return roots;
}

export function queryAll(roots: readonly ParentNode[], selector: string): Element[] {
  return roots.flatMap((root) => [...root.querySelectorAll(selector)]);
}

// ────────── fields ──────────

/** Inputs whose value is typed, one character after another. */
const TEXT_INPUTS = new Set(['text', 'email', 'tel', 'url', 'search', 'password', 'number']);

/** Inputs whose value is set by the browser's own picker or segments. */
const PICKER_INPUTS = new Set(['date', 'time', 'datetime-local', 'month', 'week', 'color']);

function inputType(el: Element | null): string | null {
  return el instanceof HTMLInputElement ? el.type : null;
}

export const isPicker = (el: Element | null): el is HTMLInputElement =>
  PICKER_INPUTS.has(inputType(el) ?? '');

export const isToggle = (el: Element | null): el is HTMLInputElement =>
  inputType(el) === 'checkbox' || inputType(el) === 'radio';

export const isRange = (el: Element | null): el is HTMLInputElement => inputType(el) === 'range';

export const isFileInput = (el: Element | null): el is HTMLInputElement => inputType(el) === 'file';

/** The outermost editable element around `el`: the one that has the focus and the text. */
function editingHost(el: Element): HTMLElement | null {
  if (!(el instanceof HTMLElement) || !el.isContentEditable) return null;
  let host = el;
  while (host.parentElement?.isContentEditable) host = host.parentElement;
  return host;
}

/** The field that takes text when typing on `el`, if there is one. */
export function textFieldOf(el: Element | null): HTMLElement | null {
  if (!el) return null;
  if (el instanceof HTMLTextAreaElement) return el;
  if (el instanceof HTMLInputElement) return TEXT_INPUTS.has(el.type) ? el : null;
  return editingHost(el);
}

/** Whether Enter puts a line in the field instead of submitting it. */
export const isMultiline = (field: HTMLElement): boolean => !(field instanceof HTMLInputElement);

export const isInputOrArea = (el: Element | null): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;

/** A field's text, with a line for each time Enter would start one. */
export function textOf(field: Element): string {
  if (isInputOrArea(field)) return field.value;
  return field instanceof HTMLElement ? editableText(field) : '';
}

/**
 * The text of an editable element, a line for each block and each break.
 *
 * `innerText` puts an empty line between paragraphs, as their margins do on the
 * page, and typing that would make a paragraph of it.
 */
function editableText(host: HTMLElement): string {
  const lines: string[] = [];
  /** The line being read, or null at the start of one. */
  let line: string | null = null;
  /** The line ends in a space that shows only if more text follows. */
  let isLoose = false;
  const endLine = (): void => {
    if (line === null) return;
    // Where line breaks are text, the last one only holds the line open.
    lines.push(isLoose ? line.trimEnd() : line.replace(/\n$/, ''));
    line = null;
    isLoose = false;
  };
  const add = (text: string, keepsSpaces: boolean): void => {
    const shown = keepsSpaces ? text : text.replace(/[ \t\r\n]+/g, ' ');
    const start = line === null || isLoose;
    const rest = start && !keepsSpaces ? shown.replace(/^ /, '') : shown;
    if (rest === '') return;
    line = (line ?? '') + rest;
    isLoose = !keepsSpaces && rest.endsWith(' ');
  };
  const read = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const { parentElement } = node;
      const text = (node.nodeValue ?? '').replace(/[\u200b\ufeff]/g, '');
      const whiteSpace = parentElement ? getComputedStyle(parentElement).whiteSpace : '';
      add(text, /^(?:pre|break-spaces)/.test(whiteSpace));
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    if (node.localName === 'br') {
      line ??= '';
      endLine();
      return;
    }
    const { display, pointerEvents } = getComputedStyle(node);
    if (display === 'none') return;
    if (!node.isContentEditable) {
      // A mention, or the like, goes as it reads. A placeholder is not there.
      if (pointerEvents !== 'none') add(node.innerText, true);
      return;
    }
    const isBlock = !/^(?:inline|contents)/.test(display);
    if (isBlock) endLine();
    node.childNodes.forEach(read);
    if (isBlock) endLine();
  };
  host.childNodes.forEach(read);
  endLine();
  // Consecutive spaces are kept apart with non-breaking ones, which nobody typed.
  return lines.join('\n').replace(/\u00a0/g, ' ');
}

// ────────── what a click is for ──────────

/** Elements that do something when clicked, whatever part of them the pointer is on. */
const INTERACTIVE_TAGS = 'a[href],button,input,select,textarea,label,summary,option';

/**
 * Roles that say the same of any element. A role alone does not: a dialog, a
 * list or a region holds other things to click.
 */
const INTERACTIVE_ROLES = new Set([
  'button',
  'checkbox',
  'combobox',
  'link',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'radio',
  'searchbox',
  'slider',
  'spinbutton',
  'switch',
  'tab',
  'textbox',
  'treeitem',
]);

export function isInteractive(el: Element): boolean {
  const role = el.getAttribute('role')?.trim().split(/\s+/)[0] ?? '';
  return el.matches(INTERACTIVE_TAGS) || INTERACTIVE_ROLES.has(role) || editingHost(el) === el;
}

/** What an event on this path is about: the nearest interactive element, or the element itself. */
export function actionTarget(path: readonly Element[]): Element | null {
  return path.find(isInteractive) ?? path[0] ?? null;
}

/** Whether the person can see the element, and so point at it. */
export function isRendered(el: Element): boolean {
  const { width, height } = el.getBoundingClientRect();
  return width > 1 && height > 1 && getComputedStyle(el).visibility === 'visible';
}
