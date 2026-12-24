/// <reference lib="dom" />

/**
 * Functions that run inside the page, through `locator.evaluate`. Each has
 * to be self-contained: only its source text travels.
 *
 * Most frameworks mirror what is typed into the `value` attribute, so the
 * markup of a login form can hold the password. Neither function lets it
 * out; they return what a person would see in its place.
 */

/** `element.outerHTML`, without the values of password fields. */
export function readHtml(element: Element): string {
  let html = element.outerHTML;
  for (const field of [element, ...element.querySelectorAll('input')]) {
    if (field instanceof HTMLInputElement && field.type === 'password') {
      const own = field.outerHTML;
      html = html.split(own).join(own.replace(/(\svalue=")[^"]+"/, '$1••••••••"'));
    }
  }
  return html;
}

/** `element.getAttribute(name)`, except for the value of a password field. */
export function readAttribute(element: Element, name: string): string | null {
  const value = element.getAttribute(name);
  const isPassword = element instanceof HTMLInputElement && element.type === 'password';
  return value && isPassword && name.toLowerCase() === 'value' ? '••••••••' : value;
}
