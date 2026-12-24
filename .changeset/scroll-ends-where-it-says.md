---
"@humanjs/playwright": minor
"@humanjs/core": minor
---

`human.scroll` ends where it says it does, and fails when it cannot.

- **It lands on the target.** An overshoot no longer goes past the edge of the page or container, where the browser absorbed the way out and still obeyed the way back: `scroll('end')` could stop a quarter of the distance short. Fractions of a pixel are carried from one wheel event to the next instead of being lost on each. After the motion the position is read back and whatever is missing is made up, so `'human'` and `'instant'` end in the same place, also on pages with `scroll-behavior: smooth` or scroll snapping.
- **`ScrollResult.to` is measured**, not the position that was planned.
- **A page scroll moves the page**, also when the cursor is resting on a list, panel or iframe that scrolls on its own.
- **`within` finds the element through its locator.** Selectors with quotes, `getByRole` / `getByText` locators and `text=` selectors work; before, they scrolled to the wrong element or not at all. A selector still means what it means on the page, and only what the container holds counts, so it no longer has to be unique on the page. A `Locator` that resolves to something outside the container is an error.
- **It scrolls what the page scrolls.** Where that is `<body>` inside a fixed `<html>`, the body moves. A page that is locked with `overflow: hidden`, as behind an open dialog, stays where it is at every speed; the humanized ones still turn the wheel. Content that starts at the far edge can be scrolled: a chat thread laid out with `column-reverse`, a row that runs from right to left.
- **`{ by }` and `{ to }` refuse what is not a finite number**, and the error names the option. `NaN` used to scroll to the top.
- **A missing or ambiguous target throws** Playwright's own error (a timeout, or a strict mode violation), like in every other primitive. It used to report success without moving. An element that is on the page but not rendered still leaves the scroll where it is.
- If images load above an element while the page is on its way to it, the scroll follows the element. A feed that grows as it is scrolled is not chased.
- The cursor walks to a container instead of appearing there, and the next action starts from it. The walk is drawn from a stream of its own, so the rest of a seeded run keeps its draws.

`planScroll` in `@humanjs/core` takes optional `bounds`, which limit the overshoot. The plan makes the same number of random draws with and without them.

**On upgrade:** a `human.scroll('#typo')` that went unnoticed now fails after the page's timeout. `{ to: Infinity }` is an error; write `'end'`. In `speed: 'instant'` a locked page used to be moved, and is not any more. Seeded wheel deltas differ by less than a pixel each.
