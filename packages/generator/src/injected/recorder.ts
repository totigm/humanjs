import { Clicks } from './clicks';
import {
  actionTarget,
  eventElement,
  eventPath,
  isMultiline,
  isPicker,
  isRange,
  isToggle,
  textFieldOf,
} from './dom';
import { Drags } from './pointer';
import { pressOf } from './press';
import { Scrolling } from './scrolling';
import { watchSelection } from './selection';
import { SensitiveFields } from './sensitive';
import { Steps, targetParams } from './steps';
import { Typing } from './typing';

declare global {
  interface Window {
    /**
     * The document being recorded, so that a re-injected script does not bind
     * its listeners twice. A window can go on to another document: a tab the
     * page opens starts out blank, and keeps its window for what it loads.
     */
    __humanjsRecording?: Document;
  }
}

/** Non-printable keys worth recording as a `press` when NOT editing a field. */
const NAV_KEYS = new Set([
  'Enter',
  'Tab',
  'Escape',
  'Backspace',
  'Delete',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);

/** Keys still meaningful as a `press` while a field is focused. */
const COMMAND_KEYS = new Set(['Enter', 'Tab', 'Escape']);

/** Keys that scroll the page natively — their scroll is reproduced by the recorded press. */
const SCROLL_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  ' ',
]);

/**
 * Keys that, held with Ctrl or Cmd in a field, edit its text: copy, paste, undo,
 * moving and deleting by word. What they did is in the value the field ends up
 * with, so recording the keys as well would do it twice.
 */
const EDITING_CHORD = /^(?:[acvxyz]|Backspace|Delete|Home|End|Arrow(?:Up|Down|Left|Right))$/i;

/** Native controls that turn Space into a click, or into a change of their own. */
const USES_SPACE = 'button,summary,input,select,textarea';

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta']);

export function installRecorder(): void {
  if (window.__humanjsRecording === document) return;
  window.__humanjsRecording = document;

  const steps = new Steps();
  const typing = new Typing(steps, new SensitiveFields(document));
  const clicks = new Clicks(steps);
  const drags = new Drags(steps);
  const scrolling = new Scrolling(steps, (event) => {
    const scroller = scrolling.scroll(event, drags.pressedPath);
    if (scroller !== undefined) drags.scrolled(scroller);
  });
  steps.onBefore = () => typing.close();

  // On the window, before anything of the page's is there to stop the event.
  // One the page made up is not the person's: what made it is, and is recorded.
  const onAny = <K extends keyof WindowEventMap>(
    type: K,
    listener: (event: WindowEventMap[K]) => void,
  ): void => window.addEventListener(type, listener, { capture: true, passive: true });
  const on = <K extends keyof WindowEventMap>(
    type: K,
    listener: (event: WindowEventMap[K]) => void,
  ): void =>
    onAny(type, (event) => {
      if (event.isTrusted) listener(event);
    });

  // Throttled "a gesture happened" ping. Lets the CLI tell a navigation caused
  // by interaction (clicked link, form submit, search-as-you-type) from a
  // user-driven one (address bar) — only the latter becomes a `goto` step.
  let lastPing = 0;
  const gesture = (): void => {
    const now = Date.now();
    if (now - lastPing < 150) return;
    lastPing = now;
    steps.gesture();
  };

  // --- Fields. `input` rather than `change`: it is the one that crosses the
  // boundary of a web component, and it fires for every kind of control.
  on('focusin', (event) => typing.look(eventElement(event)));
  on('beforeinput', (event) => {
    steps.flush('enter');
    typing.before(eventElement(event));
  });
  onAny('input', (event) => {
    const el = eventElement(event);
    if (clicks.input(el, event)) return;
    // A page that fills in a field does it again when the flow is replayed.
    if (!event.isTrusted) return;
    if (isRange(el)) {
      drags.rangeInput(el);
      return;
    }
    scrolling.keyboard();
    typing.input(el, (event as InputEvent).inputType ?? '');
  });
  on('paste', (event) => typing.paste(eventElement(event)));
  // Leaving a field sends its value without waiting for a pause.
  on('focusout', () => typing.send());

  // --- Pointer.
  on('pointerdown', (event) => {
    steps.flush('press');
    typing.settle();
    gesture();
    scrolling.pointerDown(event);
    const pressed = pressOf(event);
    clicks.pointerDown(pressed);
    drags.pointerDown(pressed);
  });
  on('pointermove', (event) => drags.pointerMove(event));
  on('pointerup', (event) => {
    if (drags.pointerUp(event)) clicks.notClicked();
    else clicks.released(event);
  });
  on('pointercancel', () => {
    drags.pointerCancel();
    clicks.notClicked();
  });
  on('dragstart', (event) => drags.dragStart(event));
  on('drop', (event) => drags.drop(event));
  on('dragend', () => drags.dragEnd());
  onAny('click', (event) => {
    if (!drags.justDragged) clicks.click(event);
  });
  on('contextmenu', (event) => {
    const el = actionTarget(eventPath(event));
    if (el) steps.add({ type: 'rightClick', params: targetParams(el) });
  });

  // --- Keyboard.
  const press = (key: string): void => {
    steps.add({ type: 'press', params: { key } });
  };
  on('keydown', (event) => {
    typing.settle();
    gesture();
    const { key } = event;
    if (MODIFIERS.has(key)) return;
    clicks.keyDown(key);
    scrolling.endGesture();

    const el = eventElement(event);
    const field = textFieldOf(el);
    // Controls whose keys show in a value that is recorded on its own.
    const holdsValue =
      field !== null || isPicker(el) || isToggle(el) || el instanceof HTMLSelectElement;

    if (event.metaKey || event.ctrlKey) {
      if (field && EDITING_CHORD.test(key)) return;
      const parts = ['Mod'];
      if (event.shiftKey) parts.push('Shift');
      if (event.altKey) parts.push('Alt');
      parts.push(key.length === 1 ? key.toUpperCase() : key);
      press(parts.join('+'));
      return;
    }

    // A scroll key reproduces its scroll on replay via the recorded press, so
    // mark it to suppress the redundant scroll step it triggers.
    if (!holdsValue && SCROLL_KEYS.has(key)) scrolling.keyboard();

    if (key === ' ') {
      if (!holdsValue && !el?.matches(USES_SPACE)) press('Space');
      return;
    }
    // Plain character typing is captured as `type` — never as a press.
    if (key.length === 1) return;

    if (key === 'Enter' && field && isMultiline(field)) {
      // Here Enter is a line of text, unless the page takes it for itself, as a
      // chat does to send. By the next event, it has said so or not.
      steps.later('enter', 0, () => {
        if (event.defaultPrevented) press('Enter');
      });
      return;
    }
    if ((holdsValue ? COMMAND_KEYS : NAV_KEYS).has(key)) press(key);
  });
  on('keyup', () => {
    steps.flush('enter');
    clicks.keyUp();
  });

  // --- Scrolling and selection.
  on('wheel', (event) => scrolling.gesture(event));
  on('touchmove', (event) => scrolling.gesture(event));
  watchSelection(steps);

  // What is still waiting for a pause happened, and this is the last chance to
  // say so. `beforeunload` comes while the page can still be heard; `pagehide`
  // covers the ways of leaving that skip it.
  const leave = (): void => {
    steps.flush();
    typing.send();
  };
  window.addEventListener('beforeunload', leave, true);
  window.addEventListener('pagehide', leave, true);
}
