/// <reference lib="dom" />

import type { BrowserContext, Page } from 'playwright';

/**
 * Canonical HumanJS cursor path — kept in lockstep with the SVG used by the
 * web app's `HumanCursorIcon`. Inlined here so the playwright package has no
 * dependency on `@humanjs/web` or DOM assets.
 */
const CURSOR_PATH = 'M 0 0 L 16 6 L 8 9.5 L 5 19 Z';

/** Options for {@link installMouseHelper}. */
export interface InstallMouseHelperOptions {
  /** Cursor fill color. Defaults to the HumanJS amber `#f5a55c`. */
  readonly color?: string;
  /** Cursor visual size in pixels. Defaults to 22. */
  readonly size?: number;
  /**
   * Render a ripple at each `mousedown` position so clicks read on video.
   * Defaults to `true`.
   */
  readonly showClicks?: boolean;
  /** Halo opacity behind the cursor. Defaults to `0.18`. */
  readonly haloOpacity?: number;
  /**
   * Which pointer to draw. Defaults to `'auto'`.
   *
   * - `'mouse'` — the arrow, following every mouse move.
   * - `'touch'` — no arrow. A contact point appears where a finger touches
   *   the page, follows it through a swipe or drag, and fades when it lifts.
   * - `'auto'` — shows whichever input the page is actually receiving. It
   *   starts as the page describes its own primary pointer (`pointer:
   *   coarse` means touch) and switches the moment the other kind of input
   *   arrives. This is what makes a context-wide install — before any page
   *   or session exists — draw the right thing on a phone context.
   *
   * `createHuman` passes the session's resolved pointer here.
   */
  readonly pointer?: 'auto' | 'mouse' | 'touch';
}

/**
 * Installs a visual cursor overlay that follows every `mousemove` on each
 * page in the target. Real synthetic motion from Playwright (e.g.
 * `human.click()`, `human.read(..., { withMotion: true })`) is *already*
 * happening — the page just doesn't render a system cursor for it. This
 * helper injects a HumanJS-styled SVG cursor that listens to mousemove
 * events and follows them, making the motion visible in headed demos and
 * screen recordings.
 *
 * On a touch pointer there is no cursor to draw. The overlay shows the
 * finger instead: a contact point where it touches down, with the same
 * ripple a click gets, for as long as it is on the glass. See the `pointer`
 * option.
 *
 * Re-runs on every navigation via `addInitScript`, so the overlay survives
 * page reloads.
 *
 * There is one cursor per page, however many times this is called and on
 * whichever of the page and its context: the first install stays, with its
 * options. An embedded document has its own, which shows only while the
 * pointer is over it.
 *
 * Accepts either a `Page` (overlay applies to that page) or a
 * `BrowserContext` (overlay applies to every page in the context, including
 * pages opened later).
 *
 * @example
 * ```ts
 * const browser = await chromium.launch({ headless: false });
 * const context = await browser.newContext();
 * await installMouseHelper(context);
 * const page = await context.newPage();
 * // human-driven actions are now visible in the page
 * ```
 */
// Cross-realm idempotency flag. We stash this on the target so a second
// `installMouseHelper(samePageOrContext)` call is a no-op instead of
// quietly stacking duplicate listeners. `Symbol.for` keeps the key stable
// across bundle boundaries if @humanjs/playwright ever ends up duplicated
// in node_modules (e.g. peer-dep resolution quirks).
const INSTALLED_FLAG = Symbol.for('@humanjs/playwright:mouse-helper:installed');

type Tagged = { [INSTALLED_FLAG]?: true };

function isInstalledOn(target: BrowserContext | Page): boolean {
  return (target as Tagged)[INSTALLED_FLAG] === true;
}

export async function installMouseHelper(
  target: BrowserContext | Page,
  options: InstallMouseHelperOptions = {},
): Promise<void> {
  // Guard against re-install on the same target. Without this, every extra
  // call adds another 'domcontentloaded' and 'page' listener, multiplying
  // the per-navigation evaluate() round-trips (the DOM guard in
  // `installScript` makes them no-ops, but the round-trips still cost).
  // An install on the page's context covers the page too.
  const context = 'context' in target ? target.context() : null;
  if (isInstalledOn(target) || (context && isInstalledOn(context))) return;
  (target as Tagged)[INSTALLED_FLAG] = true;

  const config: HelperConfig = {
    color: options.color ?? '#f5a55c',
    stroke: '#020203',
    size: options.size ?? 22,
    showClicks: options.showClicks ?? true,
    haloOpacity: options.haloOpacity ?? 0.18,
    path: CURSOR_PATH,
    pointer: options.pointer ?? 'auto',
  };

  // Register for every future navigation. Fires on goto, reload, frame
  // attachment — but, critically, NOT on `page.setContent()` (Playwright
  // doesn't treat setContent as a navigation, so its new document never
  // sees the init script). The `domcontentloaded` listener below catches
  // that case.
  await target.addInitScript(installScript, config);

  // Per-page re-injection on every DOMContentLoaded. `setContent` fires
  // this event but doesn't trigger addInitScript; this is the bridge.
  // The DOM-element guard inside `installScript` makes duplicate installs
  // into a no-op, so it's safe to run on top of addInitScript.
  const attachPageHooks = (page: Page): void => {
    page.on('domcontentloaded', () => {
      page.evaluate(installScript, config).catch(() => undefined);
    });
  };

  // Existing pages + future ones (when the target is a context).
  const pages: Page[] = 'pages' in target ? target.pages() : [target];
  for (const page of pages) attachPageHooks(page);
  if ('on' in target && 'newPage' in target) {
    // BrowserContext branch — pages opened after `installMouseHelper`
    // returns still get the same lifecycle hooks.
    target.on('page', attachPageHooks);
  }

  // Initial injection for already-loaded pages: if the page is already on a
  // document (via goto/setContent before we attached), the DOMContentLoaded
  // event already fired and our listener won't see it. Evaluate once now.
  await Promise.all(
    pages.map((page) => page.evaluate(installScript, config).catch(() => undefined)),
  );
}

interface HelperConfig {
  color: string;
  stroke: string;
  size: number;
  showClicks: boolean;
  haloOpacity: number;
  path: string;
  pointer: 'auto' | 'mouse' | 'touch';
}

/**
 * Serialized into the page and re-run on every navigation. No closures —
 * everything threads through `config`. `window` and `document` are the
 * page's globals at runtime, not the Node-side types.
 */
function installScript(config: HelperConfig) {
  // Guard on the *document*'s cursor element, not the window. `page.setContent()`
  // replaces the document (and our cursor element inside it) but keeps the
  // same `window`, so a window-level flag would falsely report "already
  // installed" while the cursor is actually gone. Querying the DOM is the
  // reliable check.
  if (document.querySelector('[data-humanjs-cursor]')) return;

  // The frame a page is, as opposed to one it embeds: an ad, a payment form.
  // The script runs in those as well, because once the pointer is over one its
  // document is the only one that hears about it.
  const isEmbedded = window !== window.top;

  const attach = () => {
    // Asked again: this may have waited for the document to load, and another
    // install on the same page waited with it.
    if (document.querySelector('[data-humanjs-cursor]')) return;

    // Which input the overlay is drawing right now. `'auto'` starts from what
    // the page says its primary pointer is and follows the events from there.
    let touchMode =
      config.pointer === 'touch' ||
      (config.pointer === 'auto' && window.matchMedia('(pointer: coarse)').matches);

    // Holds everything this draws. No size and no look of its own, whatever the
    // page or the browser says about popovers: it is one at times (see `rise`).
    const overlay = document.createElement('div');
    overlay.setAttribute('aria-hidden', 'true');
    overlay.setAttribute('data-humanjs-overlay', 'true');
    overlay.style.cssText = [
      'display: block',
      'position: fixed',
      'inset: 0 auto auto 0',
      'width: 0',
      'height: 0',
      'margin: 0',
      'padding: 0',
      'border: 0',
      'overflow: visible',
      'background: none',
      'pointer-events: none',
      'z-index: 2147483647',
    ].join('; ');

    // The browser draws dialogs, popovers and whatever is in full screen above
    // the page, and no z-index reaches them: only another one, opened later.
    // So with one of those on screen this becomes a popover, and opens again
    // each time it may have been covered. Not otherwise: a page can ask whether
    // it has a popover open, and should not be told of this one.
    const ABOVE = ':is(:modal, :popover-open, :fullscreen):not([data-humanjs-overlay])';
    const rise = (e: Event) => {
      if (e.target === overlay || !overlay.isConnected || !('showPopover' in overlay)) return;
      // The path as well: it goes into web components, where a query does not.
      const isCovered =
        document.querySelector(ABOVE) !== null ||
        e.composedPath().some((node) => node instanceof Element && node.matches(ABOVE));
      // Closes it, if it was open.
      overlay.removeAttribute('popover');
      if (!isCovered) return;
      overlay.setAttribute('popover', 'manual');
      overlay.showPopover();
    };
    for (const type of [
      'toggle',
      'fullscreenchange',
      'mouseover',
      'mousemove',
      'mousedown',
      'touchstart',
    ]) {
      window.addEventListener(type, rise, { capture: true, passive: true });
    }

    const cursor = document.createElement('div');
    cursor.setAttribute('aria-hidden', 'true');
    cursor.setAttribute('data-humanjs-cursor', 'true');
    cursor.style.cssText = [
      'position: fixed',
      'left: 0',
      'top: 0',
      `width: ${config.size}px`,
      `height: ${config.size + 4}px`,
      'pointer-events: none',
      'z-index: 2147483647',
      // Start visible at (0, 0) so the cursor is on screen from the moment
      // the page loads — without this the helper looks like nothing happened
      // until the first mousemove arrives. Not on a touch pointer: a phone
      // has no arrow parked in its corner. Nor in an embedded document, where
      // it would be a second arrow, in the corner of every one of them.
      `opacity: ${touchMode || isEmbedded ? 0 : 1}`,
      'transform: translate(0px, 0px)',
      // CSS interpolates between successive `mousemove` updates so the
      // cursor reads as continuous motion instead of discrete hops. Slightly
      // longer than the path-walker's typical step interval (~30–80ms) so
      // each tween is still settling when the next move lands → no pauses.
      'transition: transform 110ms ease-out, opacity 0.18s ease-out',
      'will-change: transform',
    ].join('; ');
    // Built one element at a time, and styled and animated from here, because
    // a page can forbid the shorter ways: `innerHTML` with Trusted Types, and
    // `style` attributes and `<style>` elements with its content security
    // policy.
    const draw = (parent: Element, name: string, attributes: Record<string, string | number>) => {
      const shape = document.createElementNS('http://www.w3.org/2000/svg', name);
      for (const [key, value] of Object.entries(attributes)) shape.setAttribute(key, `${value}`);
      parent.appendChild(shape);
      return shape;
    };
    const svg = draw(cursor, 'svg', {
      width: config.size,
      height: config.size + 4,
      viewBox: '0 0 22 24',
    });
    svg.style.overflow = 'visible';
    draw(svg, 'circle', {
      cx: 0,
      cy: 0,
      r: Math.round(config.size * 0.6),
      fill: config.color,
      opacity: config.haloOpacity,
    });
    draw(svg, 'path', {
      d: config.path,
      fill: config.color,
      stroke: config.stroke,
      'stroke-width': 0.7,
      'stroke-linejoin': 'round',
    });
    overlay.appendChild(cursor);
    document.body.appendChild(overlay);

    // The finger's contact point. Sized off the cursor (about a fingertip at
    // the default size), in the cursor's color, hidden until something
    // touches the page.
    const touchSize = Math.round(config.size * 1.45);
    const contact = document.createElement('div');
    contact.setAttribute('aria-hidden', 'true');
    contact.setAttribute('data-humanjs-touch', 'true');
    contact.style.cssText = [
      'position: fixed',
      'left: 0',
      'top: 0',
      `width: ${touchSize}px`,
      `height: ${touchSize}px`,
      `margin: -${touchSize / 2}px 0 0 -${touchSize / 2}px`,
      'box-sizing: border-box',
      'border-radius: 50%',
      `border: 1.5px solid ${config.color}`,
      `background: ${config.color}`,
      'background-clip: padding-box',
      'pointer-events: none',
      'z-index: 2147483647',
      'opacity: 0',
      'transform: translate(0px, 0px)',
      'will-change: transform, opacity',
    ].join('; ');
    overlay.appendChild(contact);

    // A tap is over in an instant — `touchstart` and `touchend` arrive
    // together. The contact point stays up this long regardless, so a tap is
    // something a viewer (and a 24fps recording) actually sees.
    const MIN_CONTACT_MS = 320;
    const CONTACT_OPACITY = '0.5';
    let contactShownAt = 0;
    let contactHideTimer = 0;
    const showContact = (x: number, y: number) => {
      window.clearTimeout(contactHideTimer);
      contact.style.transition = 'none';
      contact.style.transform = `translate(${x}px, ${y}px)`;
      contact.style.opacity = CONTACT_OPACITY;
      contactShownAt = Date.now();
    };
    const moveContact = (x: number, y: number) => {
      contact.style.transform = `translate(${x}px, ${y}px)`;
    };
    const hideContact = () => {
      const remaining = Math.max(0, MIN_CONTACT_MS - (Date.now() - contactShownAt));
      window.clearTimeout(contactHideTimer);
      contactHideTimer = window.setTimeout(() => {
        contact.style.transition = 'opacity 0.2s ease-out';
        contact.style.opacity = '0';
      }, remaining);
    };

    const ripple = (x: number, y: number, size: number) => {
      // A cursor that was taken out of the page leaves its listeners behind.
      if (!config.showClicks || !cursor.isConnected) return;
      const el = document.createElement('div');
      el.style.cssText = [
        'position: fixed',
        `left: ${x}px`,
        `top: ${y}px`,
        `width: ${size}px`,
        `height: ${size}px`,
        'border-radius: 50%',
        `border: 1.5px solid ${config.color}`,
        'pointer-events: none',
        'z-index: 2147483646',
      ].join('; ');
      overlay.appendChild(el);
      el.animate(
        [
          { transform: 'translate(-50%, -50%) scale(0.4)', opacity: 0.9 },
          { transform: 'translate(-50%, -50%) scale(2)', opacity: 0 },
        ],
        { id: 'humanjs-ripple', duration: 450, easing: 'ease-out', fill: 'forwards' },
      );
      window.setTimeout(() => el.remove(), 500);
    };

    // After a touch the browser replays it as mouse events (`mousemove`,
    // `mousedown`, `mouseup`) for pages that only listen for a mouse. Those
    // are echoes of the touch, not a mouse: for this long after one, mouse
    // events neither move the arrow nor count as a click.
    const TOUCH_ECHO_MS = 700;
    let lastTouchAt = 0;
    const isTouchEcho = () => Date.now() - lastTouchAt < TOUCH_ECHO_MS;

    const onTouchStart = (e: TouchEvent) => {
      if (config.pointer === 'mouse') return;
      const touch = e.touches[0];
      if (!touch) return;
      lastTouchAt = Date.now();
      touchMode = true;
      cursor.style.opacity = '0';
      showContact(touch.clientX, touch.clientY);
      ripple(touch.clientX, touch.clientY, touchSize);
    };
    const onTouchMove = (e: TouchEvent) => {
      if (config.pointer === 'mouse') return;
      const touch = e.touches[0];
      if (!touch) return;
      lastTouchAt = Date.now();
      moveContact(touch.clientX, touch.clientY);
    };
    const onTouchEnd = () => {
      if (config.pointer === 'mouse') return;
      lastTouchAt = Date.now();
      hideContact();
    };
    window.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
    window.addEventListener('touchmove', onTouchMove, { capture: true, passive: true });
    window.addEventListener('touchend', onTouchEnd, { capture: true, passive: true });
    window.addEventListener('touchcancel', onTouchEnd, { capture: true, passive: true });

    let lastX = 0;
    let lastY = 0;
    // On a touch pointer a few actions still have to go through the mouse
    // (a right click; a drag on a browser with no touch gestures). They are
    // drawn as what they stand in for — a press of the finger — not as an
    // arrow appearing on a phone.
    let mousePressed = false;
    const onMove = (e: MouseEvent) => {
      if (isTouchEcho()) return;
      if (config.pointer === 'touch') {
        if (mousePressed) moveContact(e.clientX, e.clientY);
        return;
      }
      // A real mouse move: whatever this was showing, it is a mouse now.
      if (touchMode) {
        touchMode = false;
        window.clearTimeout(contactHideTimer);
        contact.style.opacity = '0';
      }
      lastX = e.clientX;
      lastY = e.clientY;
      cursor.style.transform = `translate(${lastX}px, ${lastY}px)`;
      cursor.style.opacity = '1';
    };
    // Listen on both window and document so we catch synthetic mouse events
    // dispatched at either level (Playwright sends them via CDP, and the
    // target frame can vary by event source).
    window.addEventListener('mousemove', onMove, { capture: true, passive: true });
    document.addEventListener('mousemove', onMove, { capture: true, passive: true });
    document.addEventListener(
      'mouseleave',
      () => {
        cursor.style.opacity = '0';
      },
      { capture: true, passive: true },
    );

    // Entering an embedded document is the last this one hears of the pointer.
    // The cursor in there takes over, and hands it back.
    //
    // The pointer does not have to move for that: a dialog with a document in
    // it can open under one that is resting, and close again. All that either
    // side gets then is this event, with where the pointer is.
    //
    // Chromium sends it with a frame it draws after the one that shows the
    // change, and a page that holds still may not have another. So as long as
    // the cursor is in there, anything that changes out here asks for two.
    const changes = new MutationObserver(() => {
      requestAnimationFrame(() => requestAnimationFrame(() => undefined));
    });
    document.addEventListener(
      'mouseover',
      (e: MouseEvent) => {
        changes.disconnect();
        if (e.target instanceof Element && /^i?frame$/i.test(e.target.tagName)) {
          cursor.style.opacity = '0';
          changes.observe(document, { attributes: true, childList: true, subtree: true });
        } else if (!touchMode && cursor.style.opacity === '0') {
          onMove(e);
        }
      },
      { capture: true, passive: true },
    );

    window.addEventListener(
      'mousedown',
      (e: MouseEvent) => {
        if (isTouchEcho()) return;
        if (config.pointer === 'touch') {
          mousePressed = true;
          showContact(e.clientX, e.clientY);
          ripple(e.clientX, e.clientY, touchSize);
          return;
        }
        ripple(lastX, lastY, 28);
      },
      { capture: true, passive: true },
    );
    window.addEventListener(
      'mouseup',
      () => {
        if (!mousePressed) return;
        mousePressed = false;
        hideContact();
      },
      { capture: true, passive: true },
    );
  };

  if (document.body) attach();
  else document.addEventListener('DOMContentLoaded', attach, { once: true });
}
