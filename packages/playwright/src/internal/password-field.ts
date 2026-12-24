import type { Locator } from 'playwright';

/**
 * Whether text about to be entered through `locator` may be a password.
 *
 * Looks at the element itself and at whatever has focus, because those differ:
 * `human.type('label', …)` clicks a label and types into its input, and a
 * component may focus an input inside its shadow root. `autocomplete` counts as
 * well as `type`, since a "show password" toggle turns the field into
 * `type="text"` while it still holds a password.
 *
 * Answers yes when it cannot find out. The caller is deciding whether to write
 * a value into a file people commit, so an unnecessary blank is the cheap
 * mistake.
 */
export async function mayBePassword(locator: Locator): Promise<boolean> {
  try {
    return await locator.evaluate(
      (element) => {
        const isPassword = (node: Element | null): boolean =>
          node instanceof HTMLInputElement &&
          (node.type === 'password' ||
            /(?:^|\s)(?:current|new)-password(?:\s|$)/i.test(node.autocomplete));

        let focused = element.ownerDocument.activeElement;
        while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
        const labelled = element instanceof HTMLLabelElement ? element.control : null;

        return isPassword(element) || isPassword(focused) || isPassword(labelled);
      },
      undefined,
      { timeout: 1000 },
    );
  } catch {
    return true;
  }
}
