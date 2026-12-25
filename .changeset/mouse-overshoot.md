---
"@humanjs/playwright": minor
"@humanjs/core": minor
---

`mouse.overshootProbability` does what it says.

The setting has been in every personality and nothing read it. With that probability the cursor now passes its target by a few pixels, stops, and comes back, on `click` and everything that clicks, `hover`, `move`, the approach of `selectOption` / `upload` / `selectText`, and the grab of a `drag`. Not on the drop, not on short moves, and never on a touch pointer. The action lands on the same point either way.

The presets already had values for it: 0.05 for `careful`, 0.03 for `fast`, 0.15 for `distracted`, 0.005 for `precise`. Set it to 0 for a cursor that always goes straight there.

**Seeded runs:** overshoots are drawn from a stream of their own. A seeded run without one is identical to the same run before, and in a run with one everything else stays the same: the clicks land on the same points, and the typing has the same rhythm.
