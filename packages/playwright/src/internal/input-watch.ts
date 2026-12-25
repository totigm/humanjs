/// <reference lib="dom" />

import type { JSHandle, Locator } from 'playwright';
import { SECRET_FIELDS } from './secret-fields';

/** What is known about the fields that a piece of text went into. */
export type InputSeen =
  /** At least one of them holds something that must not be written down. */
  | 'secret'
  /** None of them does. */
  | 'plain'
  /**
   * The first one does not, and what came after it is not known: the page is
   * going away, the focus moved to where it could not be followed, or a tab
   * that should have moved it was put into the text.
   */
  | 'lost';

/** Ends a watch. Never rejects, and never waits long for a page that is stuck. */
export type EndWatch = () => Promise<InputSeen>;

/** Longest wait for a page to answer. */
const ANSWER_WAIT_MS = 1000;

/**
 * Follows the text entered from now on, to tell whether any of it goes into a
 * field for secrets: a password, or what the page declares as a one-time code
 * or a card number. `locator` is the field it starts in, already focused.
 *
 * Looks at the element itself and at whatever has focus, because those differ:
 * `human.type('label', …)` clicks a label and types into its input, and a
 * component may focus an input inside its shadow root. `autocomplete` counts as
 * well as `type`, since a "show password" toggle turns the field into
 * `type="text"` while it still holds a password.
 *
 * Looking at the first field is not enough. A tab moves on to the next one, a
 * page may do the same on Enter or once a field is full, and the rest of the
 * text goes there.
 *
 * The answer is `'secret'` when the first field cannot be inspected. The caller
 * is deciding whether to write a value into a file people commit, so an
 * unnecessary blank is the cheap mistake.
 */
export async function watchInput(locator: Locator): Promise<EndWatch> {
  // In two steps: Playwright 1.49 has no time limit on `locator.evaluateHandle`.
  const element = await locator.elementHandle({ timeout: ANSWER_WAIT_MS }).catch(() => null);
  const watch = element && (await inTime(element.evaluateHandle(startWatch, SECRET_FIELDS), null));
  dispose(element);
  if (watch === null) return async () => 'secret';

  // Known before any text goes in. Entering it may well take the page away, as
  // submitting a sign-in form does, and there would be nobody left to ask.
  const first = await inTime(
    watch.evaluate((started) => started.seen()),
    'lost',
  );
  return async () => {
    const seen = await inTime(
      watch.evaluate((started) => started.end()),
      'lost',
    );
    dispose(watch);
    return first === 'plain' ? seen : 'secret';
  };
}

/** The same question about a field nothing is being entered into. */
export async function mayBeSecret(field: Locator): Promise<boolean> {
  const endWatch = await watchInput(field);
  return (await endWatch()) !== 'plain';
}

/** What the page answers, or `otherwise` when it fails to, or takes too long. */
async function inTime<T, const F>(answer: Promise<T>, otherwise: F): Promise<T | F> {
  let timer: NodeJS.Timeout | undefined;
  const tooLate = new Promise<F>((resolve) => {
    timer = setTimeout(resolve, ANSWER_WAIT_MS, otherwise);
  });
  try {
    return await Promise.race([answer, tooLate]);
  } catch {
    return otherwise;
  } finally {
    clearTimeout(timer);
  }
}

function dispose(handle: JSHandle | null): void {
  void handle?.dispose().catch(() => undefined);
}

interface PageWatch {
  readonly seen: () => InputSeen;
  /** The same, for the last time. */
  readonly end: () => Promise<InputSeen>;
}

/** Runs in the page, so it can use nothing from outside. */
function startWatch(element: Element, secretFields: string): PageWatch {
  const isSecret = (node: unknown): boolean => {
    if (!(node instanceof Element)) return false;
    if (node.matches(secretFields)) return true;
    // A component that keeps its fields to itself: nobody can say what they are.
    return (
      node instanceof HTMLElement &&
      node.localName.includes('-') &&
      !node.shadowRoot &&
      !node.isContentEditable
    );
  };

  const page = element.ownerDocument;
  const view = page.defaultView ?? window;
  let focused = page.activeElement;
  while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
  const labelled = element instanceof HTMLLabelElement ? element.control : null;

  let secret = isSecret(focused) || isSecret(labelled);
  let lost = false;
  let tabPressed = false;

  // Text only: a tab or an Enter leaves nothing in the field it is pressed in.
  // The path, and not the target, because that one stops at a shadow root.
  const onText = (event: Event): void => {
    const text = event instanceof KeyboardEvent ? event.key : (event as InputEvent).data;
    const isText = event instanceof KeyboardEvent ? text?.length === 1 : Boolean(text);
    if (isText && isSecret(event.composedPath()[0])) secret = true;
    // A tab nobody pressed. The rest was meant for the next field.
    if (event.type === 'beforeinput' && text === '\t' && !tabPressed) lost = true;
    tabPressed = event.type === 'keydown' && text === 'Tab';
  };
  // What happens in another document is not heard here.
  const onLeave = (): void => {
    if (view !== view.top || page.activeElement?.matches('iframe, frame')) lost = true;
  };
  // The next page is on its way, and text can still go into this one meanwhile.
  // A submit says so at once, `beforeunload` only when the browser gets to it.
  const onUnload = (): void => {
    lost = true;
  };
  const submits: Event[] = [];
  const onSubmit = (event: Event): void => {
    submits.push(event);
  };
  const listeners = [
    ['keydown', onText],
    ['beforeinput', onText],
    ['blur', onLeave],
    ['submit', onSubmit],
    ['beforeunload', onUnload],
  ] as const;
  for (const [type, listener] of listeners) view.addEventListener(type, listener, true);

  const seen = (): InputSeen => {
    // Asked again each time, for a field that turns into a password on the way.
    if (secret || isSecret(element)) return 'secret';
    // By now the page has had its chance to handle the form itself.
    return lost || submits.some((submit) => !submit.defaultPrevented) ? 'lost' : 'plain';
  };
  return {
    seen,
    end: async () => {
      // `form.submit()` fires no event, and only queues the way out.
      await new Promise((resolve) => setTimeout(resolve));
      for (const [type, listener] of listeners) view.removeEventListener(type, listener, true);
      return seen();
    },
  };
}
