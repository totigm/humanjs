/// <reference lib="dom" />

/**
 * Functions that run inside the page, through `locator.evaluate`. Each has
 * to be self-contained: only its source text travels.
 *
 * Most frameworks mirror what is typed into the `value` attribute, so the
 * markup of a login form can hold the password. Neither function lets it
 * out. `secretFields` is the selector of the fields that this is about.
 */

/** `element.outerHTML`, without the values of `secretFields`. */
export function readHtml(element: Element, secretFields: string): string {
  let html = element.outerHTML;
  const hide = (field: Element): void => {
    const own = field.outerHTML;
    const hidden = own
      .replace(/(\svalue=")[^"]+"/, '$1••••••••"')
      // What a text area holds from the start is its content.
      .replace(/>[^<]+(?=<\/textarea>$)/, '>••••••••');
    html = html.split(own).join(hidden);
  };
  const visit = (root: ParentNode): void => {
    root.querySelectorAll(secretFields).forEach(hide);
    // The content of a template is markup too, and no selector reaches it.
    for (const template of root.querySelectorAll('template')) visit(template.content);
  };
  if (element.matches(secretFields)) hide(element);
  if (element instanceof HTMLTemplateElement) visit(element.content);
  visit(element);
  return html;
}

/** `element.getAttribute(name)`, except for the value of one of `secretFields`. */
export function readAttribute(
  element: Element,
  { name, secretFields }: { readonly name: string; readonly secretFields: string },
): string | null {
  const value = element.getAttribute(name);
  const isSecret = name.toLowerCase() === 'value' && element.matches(secretFields);
  return value && isSecret ? '••••••••' : value;
}
