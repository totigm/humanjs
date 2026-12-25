---
"@humanjs/playwright": minor
"@humanjs/core": minor
---

Point with a finger on touch contexts.

On a browser context created with `hasTouch: true` (a Playwright device descriptor, a mobile project), `createHuman` now drives the page with touch instead of a mouse, and the same script runs unchanged:

- `click`, `check`, the focusing press of `type` — a tap through `locator.tap()`, with the same actionability checks and `targetShifts` reporting as a click. The reach keeps its timing but dispatches nothing; there is no misclick.
- `doubleClick` — two taps the page receives as one `dblclick`.
- `hover` / `move` — bring the target into view and take the time a hand takes to reach it, `hover` with a dwell at the end; nothing is dispatched, because a touch screen has no hover.
- `scroll` — a swipe that comes to rest before lifting and is measured after every stroke and corrected until it lands within 2px.
- `drag` — press, hold, slide, lift. Both ends have to fit on the screen together, because a finger that holds something cannot scroll; if they do not, it fails before touching anything. A drag that fails later is cancelled (`touchcancel`), so it does not tap its source.
- The cursor overlay becomes a contact point with a tap ripple, visible in recordings.

New option `pointer: 'auto' | 'mouse' | 'touch'` (default `'auto'`), and `human.pointer` reports which one the session uses. `'auto'` asks Playwright whether the context accepts taps, so a touchscreen laptop on a desktop context keeps the mouse. `pointer` never emulates a device; the context does.

Swipes and touch drags use the Chrome DevTools Protocol and are Chromium-only; elsewhere scroll uses plain humanized scrolling and drag uses the mouse. `rightClick` stays a right-button click: in emulated mobile Chromium a long press fires no `contextmenu`.

`@humanjs/core` exports the `Pointer` type and `PluginContext.pointer`, so plugins can tell which input a session uses.
