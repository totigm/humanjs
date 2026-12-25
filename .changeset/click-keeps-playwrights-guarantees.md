---
"@humanjs/playwright": minor
"@humanjs/core": minor
---

Humanized actions now keep Playwright's guarantees: they land on the element that was asked for, and fail when a plain Playwright action would.

A humanized click measures its target, walks the cursor there for most of a second, and then pressed **at the coordinates it had measured before the walk**. Whatever the page did in between was ignored, and the action reported success:

| Page | `speed: 'human'` (before) | `speed: 'instant'` |
|---|---|---|
| Target covered by an overlay | resolved; the overlay got the click | throws |
| Target is `disabled` | resolved; nothing was clicked | throws |
| Layout shifts 60px during the approach | resolved; asked for **Save**, clicked **Delete account** | clicks Save |

So the same test could pass humanized and fail in CI, and an agent could be told `clicked #buy` about a click that went to a cookie banner.

The press now goes through the locator — `locator.click()` at the exact spot the cursor is resting on — so it carries Playwright's actionability checks at the moment it happens. Both speeds give the same answer on all three pages above. The same applies to `rightClick`, `doubleClick`, the focusing click inside `type` / `paste` / `clear`, `check` / `uncheck`, `hover`, and the grab of a `drag`. An element that is attached but not visible yet is now waited for, as Playwright does, instead of failing immediately.

**This can turn a passing humanized run into a failing one.** Where it does, the click was not reaching its target before either; the error now says what was in the way.

Before pressing, the cursor looks again and walks to a target that moved, also when the page is still busy with whatever moved it. Each correction is reported:

- `ActionResult.targetShifts` — `{ dx, dy }` in CSS pixels, one entry per re-aim — on the result every plugin's `afterAction` receives, and on the matching event of a recorded timeline. New `TargetShift` type exported from `@humanjs/core`.
- `targetShiftReporter(report)` — a ready-made plugin that turns those into one line each (`click #save: target moved 60px down while the cursor was on its way to it`) — and `describeTargetShifts(shifts)`, the formatter behind it.
- The `@humanjs/playwright/test` fixture attaches each one to the test as a `target shifted` annotation, visible in the HTML report.

A reported shift is a place where a real user, who cannot re-aim mid-reach, would have clicked whatever slid under their cursor. A target that moved and is still under the cursor, like a button that lifts on `:hover`, is not one, and neither is a scroll the library did itself.

The spot is picked on the element, not only inside its box. A link that wraps onto a second line, or anything rotated or round, has a box with parts that belong to something else, and those are avoided.

`drag` reaches further, and always lets go:

- A drop target that is off screen is scrolled to: before the grab if both ends fit on the screen together, otherwise with the button held.
- A drop target that changes when the drag starts ("Drag files here" becoming "Release to drop") is still the one that was asked for, and gets the drop.
- If the drop cannot be reached, the action fails with the button released and the source not clicked. The button used to stay down for whatever came next.

After an action that had to scroll, the next one starts from where the cursor really is, also in `speed: 'instant'`.

Not changed: raw `Point` targets are clicked as given (there is no element to check against), and the drop of a `drag` is not checked (mid-drag, the element under the cursor is the one being dragged). `speed: 'instant'` hover and the instant-mode grab of a drag now go through `locator.hover()` as well, so they agree with their humanized counterparts. Seeded runs on a page that holds still are unchanged, and on one that moves only the correction differs: it is drawn from a stream of its own.
