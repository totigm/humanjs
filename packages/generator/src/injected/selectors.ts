import { Names, normalizeSpace, roleOf } from './accessible-name';
import { queryAll, searchRoots } from './dom';

/**
 * Ranked selector inference — runs in the page (needs the live DOM).
 *
 * Returns Playwright locator strings best-first, following the HumanJS
 * preference order: ARIA role + accessible name → aria-label → visible text →
 * test id → `#id` → CSS path → XPath. The first is what gets used; the
 * dashboard's selector picker lets the user choose another.
 *
 * Every candidate is checked against the page. One that finds anything besides
 * this element would fail on replay, or act on the wrong one, so those go to the
 * end: still there to choose, for a page that will look different by then.
 */

const TEST_ID_ATTRS = ['data-testid', 'data-test-id', 'data-test', 'data-qa'];

/** A longer name is the content of a whole card, and changes with it. */
const MAX_NAME = 200;
const MAX_TEXT = 50;

/** Roles that say an element is nothing in particular. */
const NO_ROLE = new Set(['none', 'presentation', 'generic']);

/** Elements whose text is a value, or not theirs to click by. */
const NOT_BY_TEXT = 'input,textarea,select,html,body';

function quote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Whether `found` is this element and nothing else. */
const isOnly = (found: readonly Element[], el: Element): boolean =>
  found.length === 1 && found[0] === el;

/** Elements Playwright would find for `role=<role>[name="<name>"]`, up to two. */
function byRole(roots: readonly ParentNode[], names: Names, role: string, name: string): Element[] {
  const found: Element[] = [];
  for (const el of queryAll(roots, '*')) {
    if (roleOf(el) !== role || names.isHidden(el) || names.nameOf(el) !== name) continue;
    found.push(el);
    if (found.length === 2) break;
  }
  return found;
}

/** The stretches of text directly inside an element, split where a child element is. */
function textRuns(parent: ParentNode): string[] {
  const runs = [''];
  for (const node of parent.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) runs.push((runs.pop() ?? '') + (node.nodeValue ?? ''));
    else if (node.nodeType === Node.ELEMENT_NODE) runs.push('');
  }
  return runs.map(normalizeSpace).filter(Boolean);
}

/** Elements Playwright would find for `text="<text>"`. */
function byText(roots: readonly ParentNode[], text: string): Element[] {
  const found = new Set<Element>();
  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const { parentElement, nodeValue } = walker.currentNode;
      const part = normalizeSpace(nodeValue ?? '');
      if (!parentElement || !part || !text.includes(part) || found.has(parentElement)) continue;
      if (parentElement.closest('head,script,style,noscript')) continue;
      if (textRuns(parentElement).includes(text)) found.add(parentElement);
    }
  }
  for (const el of queryAll(roots, 'input')) {
    const input = el as HTMLInputElement;
    if (/^(button|submit|reset)$/.test(input.type) && normalizeSpace(input.value) === text) {
      found.add(input);
    }
  }
  return [...found];
}

/** The shortest path of tags from an ancestor that finds only `el` inside its own tree. */
function pathInTree(el: Element): string {
  if (el === document.documentElement) return 'html';
  const tree = el.getRootNode() as Document | ShadowRoot;
  const parts: string[] = [];
  let node: Element | null = el;
  while (node && node !== document.documentElement) {
    if (node.id) {
      const byId = [`#${CSS.escape(node.id)}`, ...parts].join(' > ');
      if (isOnly([...tree.querySelectorAll(byId)], el)) return byId;
    }
    const { localName } = node;
    const siblings: Element[] = [...(node.parentNode?.children ?? [])].filter(
      (sibling) => sibling.localName === localName,
    );
    const position = siblings.length > 1 ? `:nth-of-type(${siblings.indexOf(node) + 1})` : '';
    parts.unshift(`${CSS.escape(localName)}${position}`);
    if (isOnly([...tree.querySelectorAll(parts.join(' > '))], el)) break;
    node = node.parentElement;
  }
  return parts.join(' > ');
}

/** A CSS path to `el`, through its host first when the same path exists in another component. */
function cssPath(el: Element, roots: readonly ParentNode[]): string {
  const path = pathInTree(el);
  const found = queryAll(roots, path);
  if (isOnly(found, el)) return path;

  const tree = el.getRootNode();
  if (tree instanceof ShadowRoot) {
    const inHost = queryAll(searchRoots(tree.host), path);
    const host = cssPath(tree.host, roots);
    return isOnly(inHost, el)
      ? `${host} >> ${path}`
      : `${host} >> ${path} >> nth=${inHost.indexOf(el)}`;
  }
  return found.length > 1 ? `${path} >> nth=${found.indexOf(el)}` : path;
}

function xpath(el: Element): string | null {
  const parts: string[] = [];
  let node: Element | null = el;
  while (node && node !== document.documentElement) {
    let index = 1;
    let sibling = node.previousElementSibling;
    while (sibling) {
      if (sibling.localName === node.localName) index += 1;
      sibling = sibling.previousElementSibling;
    }
    parts.unshift(`${node.localName}[${index}]`);
    node = node.parentElement;
  }
  const path = `//${parts.join('/')}`;
  try {
    // XPath sees neither shadow roots nor, by plain tag name, SVG.
    const { singleNodeValue } = document.evaluate(
      path,
      document,
      null,
      XPathResult.FIRST_ORDERED_NODE_TYPE,
      null,
    );
    return singleNodeValue === el ? path : null;
  } catch {
    return null;
  }
}

/**
 * Build the ranked list of locator-string candidates for `el`, best first.
 *
 * The text of a button may sit in a span inside it, and clicking the span is
 * clicking the button. With `itself`, only selectors of `el` will do.
 */
export function inferSelectors(
  el: Element,
  { itself = false }: { readonly itself?: boolean } = {},
): string[] {
  const roots = searchRoots(document);
  const unique: string[] = [];
  const ambiguous: string[] = [];
  const add = (selector: string, found: readonly Element[]): void => {
    if (isOnly(found, el)) unique.push(selector);
    else if (found.includes(el)) ambiguous.push(selector);
  };

  const role = roleOf(el);
  const names = new Names(roots);
  const name = role ? names.nameOf(el) : '';
  if (role && !NO_ROLE.has(role) && name && name.length <= MAX_NAME) {
    add(`role=${role}[name=${quote(name)}]`, byRole(roots, names, role, name));
  }

  const attribute = (attr: string): void => {
    const value = el.getAttribute(attr);
    if (!value || value.length > MAX_NAME || /[\r\n]/.test(value)) return;
    const selector = `[${attr}=${quote(value)}]`;
    add(selector, queryAll(roots, `[${attr}="${CSS.escape(value)}"]`));
  };
  attribute('aria-label');

  const text = el.matches(NOT_BY_TEXT) ? '' : normalizeSpace(el.textContent ?? '');
  if (text && text.length <= MAX_TEXT) {
    const found = byText(roots, text);
    const standsFor = (match: Element): boolean => !itself && el.contains(match);
    add(
      `text=${quote(text)}`,
      found.map((match) => (standsFor(match) ? el : match)),
    );
  }

  TEST_ID_ATTRS.forEach(attribute);

  if (el.id) {
    const byId = `#${CSS.escape(el.id)}`;
    add(byId, queryAll(roots, byId));
  }

  const path = cssPath(el, roots);
  if (!unique.includes(path)) unique.push(path);

  const byXpath = xpath(el);
  if (byXpath) unique.push(`xpath=${byXpath}`);

  return [...unique, ...ambiguous];
}
