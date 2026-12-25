import { parentOf, queryAll } from './dom';
import { isSensitive } from './sensitive';

/**
 * Roles and accessible names as Playwright's `role=` engine computes them.
 *
 * A recorded `role=link[name="Title Desc"]` finds its element again only if the
 * name is the same to the character, so this follows the parts of the ARIA
 * name computation that show in real pages: labels, native alternatives,
 * nested controls, hidden content, and the space a block element puts between
 * its text and its neighbour's. The browser tests compare the two.
 */

const IMPLICIT_ROLES: Readonly<Record<string, string>> = {
  article: 'article',
  button: 'button',
  dialog: 'dialog',
  fieldset: 'group',
  h1: 'heading',
  h2: 'heading',
  h3: 'heading',
  h4: 'heading',
  h5: 'heading',
  h6: 'heading',
  li: 'listitem',
  nav: 'navigation',
  option: 'option',
  p: 'paragraph',
  svg: 'img',
  table: 'table',
  textarea: 'textbox',
  tr: 'row',
};

const INPUT_ROLES: Readonly<Record<string, string>> = {
  button: 'button',
  checkbox: 'checkbox',
  file: 'button',
  image: 'button',
  number: 'spinbutton',
  radio: 'radio',
  range: 'slider',
  reset: 'button',
  submit: 'button',
};

const LISTED_INPUTS = new Set(['email', 'search', 'tel', 'text', 'url']);
const PLACEHOLDER_INPUTS = new Set(['email', 'number', 'password', 'search', 'tel', 'text', 'url']);

/** Roles an element may be given. Playwright skips any other word in `role`. */
const KNOWN_ROLES = new Set(
  (
    'alert alertdialog application article banner blockquote button caption cell checkbox code ' +
    'columnheader combobox complementary contentinfo definition deletion dialog directory ' +
    'document emphasis feed figure form generic grid gridcell group heading img insertion link ' +
    'list listbox listitem log main mark marquee math menu menubar menuitem menuitemcheckbox ' +
    'menuitemradio meter navigation none note option paragraph presentation progressbar radio ' +
    'radiogroup region row rowgroup rowheader scrollbar search searchbox separator slider ' +
    'spinbutton status strong subscript superscript switch tab table tablist tabpanel term ' +
    'textbox time timer toolbar tooltip tree treegrid treeitem'
  ).split(' '),
);

/** Roles named by what is inside them. */
const NAMED_BY_CONTENT = new Set(
  (
    'button cell checkbox columnheader gridcell heading link menuitem menuitemcheckbox ' +
    'menuitemradio option radio row rowheader switch tab tooltip treeitem'
  ).split(' '),
);

/** Roles that pass their content on to the name of what contains them. '' is no role. */
const TRANSPARENT = new Set([
  '',
  ...(
    'caption code contentinfo definition deletion emphasis insertion list listitem mark none ' +
    'paragraph presentation region row rowgroup strong subscript superscript table term time'
  ).split(' '),
]);

/** Roles that cannot be named. */
const NAMELESS = new Set(
  (
    'caption code definition deletion emphasis generic insertion mark paragraph presentation ' +
    'strong subscript superscript term time'
  ).split(' '),
);

/** Roles that stand for a value when they are part of another name. */
const VALUED = new Set(['meter', 'progressbar', 'scrollbar', 'slider', 'spinbutton']);

/** The child that captions an element. */
const CAPTIONS: Readonly<Record<string, string>> = {
  fieldset: 'legend',
  figure: 'figcaption',
  svg: 'title',
  table: 'caption',
};

const IGNORED_TAGS = new Set(['script', 'style', 'noscript', 'template']);

export function normalizeSpace(value: string): string {
  return value
    .replace(/[\u200b\u00ad]/g, '')
    .trim()
    .replace(/\s+/g, ' ');
}

function referenced(el: Element, attribute: string): Element[] {
  const root = el.getRootNode();
  if (!(root instanceof Document || root instanceof ShadowRoot)) return [];
  const ids = (el.getAttribute(attribute) ?? '').split(/\s+/).filter(Boolean);
  const found = ids.map((id) => root.getElementById(id));
  return [...new Set(found)].filter((ref): ref is HTMLElement => ref !== null);
}

/** Attributes that say something of an element whatever its role is. */
const GLOBAL_ARIA = (
  'atomic busy controls current describedby details dropeffect flowto grabbed hidden ' +
  'keyshortcuts live owns relevant roledescription'
)
  .split(' ')
  .map((name) => `[aria-${name}]`)
  .join();
const FOCUSABLE =
  'a[href],area[href],button,details,select,textarea,input:not([hidden]),[tabindex]';

/** Whether an element has too much to say to be `none`, so that its own role stands. */
function keepsItsRole(el: Element, role: string | null): boolean {
  const nameable = !NAMELESS.has(role ?? '');
  return (
    el.matches(GLOBAL_ARIA) ||
    (nameable && el.matches('[aria-label],[aria-labelledby]')) ||
    (el.matches(FOCUSABLE) && !el.matches(':disabled'))
  );
}

/** The element's ARIA role, or null when it has none worth naming. */
export function roleOf(el: Element): string | null {
  const given = (el.getAttribute('role') ?? '').split(/\s+/).find((role) => KNOWN_ROLES.has(role));
  if (given && given !== 'none' && given !== 'presentation') return given;
  const own = nativeRole(el);
  return given && !keepsItsRole(el, own) ? given : own;
}

/** The role HTML gives an element. */
function nativeRole(el: Element): string | null {
  const tag = el.localName;
  if (tag === 'a' || tag === 'area') return el.hasAttribute('href') ? 'link' : null;
  if (tag === 'img') return el.getAttribute('alt') === '' ? null : 'img';
  if (el instanceof HTMLSelectElement) return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
  if (el instanceof HTMLInputElement) {
    if (el.type === 'hidden') return null;
    if (LISTED_INPUTS.has(el.type)) {
      if (referenced(el, 'list')[0] instanceof HTMLDataListElement) return 'combobox';
      return el.type === 'search' ? 'searchbox' : 'textbox';
    }
    return INPUT_ROLES[el.type] ?? 'textbox';
  }
  return IMPLICIT_ROLES[tag] ?? null;
}

interface Walk {
  /** What asked for this element's text. */
  readonly via: 'self' | 'content' | 'label' | 'reference';
  /** Started from a hidden element someone pointed at, so hidden text counts. */
  readonly hidden: boolean;
  readonly seen: Set<Element>;
  /** Set when the text of a sensitive field went into the name. */
  readonly secret: { found: boolean };
}

/**
 * Answers about names, for as long as the page stays as it is. Telling whether
 * a selector is unique asks about every element with the same role, and those
 * share their ancestors and their labels.
 */
export class Names {
  readonly #labels = new Map<Element, HTMLLabelElement[]>();
  readonly #concealed = new Map<Element, boolean>();

  constructor(roots: readonly ParentNode[]) {
    // `control.labels` looks through the whole page for each control.
    for (const label of queryAll(roots, 'label') as HTMLLabelElement[]) {
      if (!label.control) continue;
      this.#labels.set(label.control, [...(this.#labels.get(label.control) ?? []), label]);
    }
  }

  /** Hidden from assistive technology, which is also hidden from the `role=` engine. */
  isHidden(el: Element): boolean {
    if (IGNORED_TAGS.has(el.localName)) return true;
    return getComputedStyle(el).visibility !== 'visible' || this.#isConcealed(el);
  }

  /** Whether the element or something around it is not displayed, or says it is hidden. */
  #isConcealed(el: Element): boolean {
    const known = this.#concealed.get(el);
    if (known !== undefined) return known;
    const parent = parentOf(el);
    const concealed =
      getComputedStyle(el).display === 'none' ||
      el.getAttribute('aria-hidden')?.toLowerCase() === 'true' ||
      (parent !== null && this.#isConcealed(parent));
    this.#concealed.set(el, concealed);
    return concealed;
  }

  /**
   * The element's name, or '' when it has none that can be written down: a
   * password in the middle of a label is part of its name too.
   */
  nameOf(el: Element): string {
    if (NAMELESS.has(roleOf(el) ?? '')) return '';
    const secret = { found: false };
    const text = this.#text(el, { via: 'self', hidden: false, seen: new Set(), secret });
    return secret.found ? '' : normalizeSpace(text);
  }

  #text(el: Element, walk: Walk): string {
    if (walk.seen.has(el) || IGNORED_TAGS.has(el.localName)) return '';
    if (!walk.hidden && this.isHidden(el)) return '';

    const labelledBy = referenced(el, 'aria-labelledby');
    if (walk.via !== 'reference') {
      const name = this.#join(labelledBy, 'reference', walk);
      if (name) return name;
    }

    const role = roleOf(el) ?? '';
    if (walk.via !== 'self') {
      const value = this.#controlValue(el, role, walk);
      if (value !== null) {
        walk.seen.add(el);
        return value;
      }
    }

    // From here on it has had its say. A label around a field leads back to the
    // field, whose value is not part of its own name.
    walk.seen.add(el);

    const ariaLabel = el.getAttribute('aria-label') ?? '';
    if (ariaLabel.trim()) return ariaLabel;

    if (role !== 'none' && role !== 'presentation' && labelledBy.length === 0) {
      const native = this.#nativeName(el, walk);
      if (native !== null) return native;
    }

    const fromContent =
      NAMED_BY_CONTENT.has(role) ||
      el.localName === 'summary' ||
      walk.via === 'label' ||
      walk.via === 'reference' ||
      (walk.via === 'content' && TRANSPARENT.has(role));
    if (fromContent) {
      const content = this.#contentText(el, walk);
      if (walk.via === 'self' ? content.trim() : content) return content;
    }
    return el.getAttribute('title') ?? '';
  }

  /** The text of elements that name another, which may be hidden themselves. */
  #join(els: readonly Element[], via: 'label' | 'reference', walk: Walk): string {
    return els
      .map((el) => this.#text(el, { ...walk, via, hidden: this.isHidden(el) }))
      .filter(Boolean)
      .join(' ');
  }

  /** What a control nested in someone else's name stands for, or null when it is not one. */
  #controlValue(el: Element, role: string, walk: Walk): string | null {
    if (isSensitive(el)) walk.secret.found = true;
    if (role === 'textbox' || role === 'searchbox') {
      const isField = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
      return isField ? el.value : (el.textContent ?? '');
    }
    if (role === 'combobox' || role === 'listbox') {
      if (el instanceof HTMLInputElement) return el.value;
      const chosen =
        el instanceof HTMLSelectElement
          ? [...el.selectedOptions]
          : [...el.querySelectorAll('[role="option"][aria-selected="true"]')];
      return chosen
        .map((option) => this.#text(option, { ...walk, via: 'content' }))
        .filter(Boolean)
        .join(' ');
    }
    if (VALUED.has(role)) {
      const attributes = ['aria-valuetext', 'aria-valuenow', 'value'];
      const given = attributes.find((attribute) => el.hasAttribute(attribute));
      return given ? (el.getAttribute(given) ?? '') : '';
    }
    return role === 'menu' ? '' : null;
  }

  /** The name HTML itself gives an element, or null when that is not how it is named. */
  #nativeName(el: Element, walk: Walk): string | null {
    const title = el.getAttribute('title') ?? '';
    const labels = this.#labels.get(el);
    const byLabels = labels ? this.#join(labels, 'label', walk) : null;

    if (el instanceof HTMLInputElement) {
      if (el.type === 'button') return el.value.trim() ? el.value : title;
      if (el.type === 'submit') return el.value.trim() ? el.value : 'Submit';
      if (el.type === 'reset') return el.value.trim() ? el.value : 'Reset';
      if (byLabels !== null) return byLabels;
      if (el.type === 'file') return 'Choose File';
      if (el.type === 'image') return el.alt.trim() ? el.alt : title || 'Submit';
      return title || (PLACEHOLDER_INPUTS.has(el.type) ? el.placeholder : '');
    }
    if (el instanceof HTMLTextAreaElement) return byLabels ?? (title || el.placeholder);
    if (el instanceof HTMLSelectElement) return byLabels ?? title;
    if (el instanceof HTMLButtonElement) return byLabels;
    if (el.localName === 'img' || el.localName === 'area') return el.getAttribute('alt') || title;

    const caption = CAPTIONS[el.localName];
    if (!caption) return null;
    const child = [...el.children].find((candidate) => candidate.localName === caption);
    if (child) return this.#join([child], 'reference', walk);
    return el.localName === 'table' || el.localName === 'svg' ? null : title;
  }

  /** The text inside an element, with a space where a block or a line starts or ends. */
  #contentText(el: Element, walk: Walk): string {
    const inner: Walk = { ...walk, via: walk.via === 'self' ? 'content' : walk.via };
    let text = pseudoText(el, '::before');
    const add = (node: Node): void => {
      if (node instanceof Element) {
        const block = getComputedStyle(node).display !== 'inline' || node.localName === 'br';
        const token = this.#text(node, inner);
        text += block ? ` ${token} ` : token;
      } else if (node.nodeType === Node.TEXT_NODE) {
        text += node.textContent ?? '';
      }
    };

    const assigned = el instanceof HTMLSlotElement ? el.assignedNodes() : [];
    if (assigned.length > 0) {
      assigned.forEach(add);
    } else {
      for (const root of [el, el.shadowRoot]) {
        // What is slotted elsewhere is read where the slot puts it.
        for (const node of root?.childNodes ?? []) if (!(node as Text).assignedSlot) add(node);
      }
      referenced(el, 'aria-owns').forEach(add);
    }
    return text + pseudoText(el, '::after');
  }
}

/** Text a stylesheet adds, which Playwright counts too: icon fonts, "required" stars. */
function pseudoText(el: Element, pseudo: '::before' | '::after'): string {
  const { content, display, visibility } = getComputedStyle(el, pseudo);
  if (!content || display === 'none' || visibility === 'hidden') return '';
  // `"★" / "rated"`: what follows the slash is the text for assistive technology.
  const strings = (content.split(/" \/ /).at(-1) ?? '').match(/"(?:[^"\\]|\\.)*"?/g);
  if (!/^\s*"/.test(content) || !strings) return '';
  const text = strings
    .map((quoted) => quoted.replace(/^"|"$/g, '').replace(/\\(.)/g, '$1'))
    .join('');
  return display === 'inline' ? text : ` ${text} `;
}
