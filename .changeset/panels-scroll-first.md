---
"@humanjs/playwright": patch
---

A target inside a list, a sidebar, a board or an embedded document is scrolled to in there.

A click on a row further down a scrollable list scrolled the whole page to where the row would have been, and back, with the list jumping to the row at the last moment. Now the list scrolls, with the same motion as `human.scroll({ within })`, and the page only moves if the list itself is off screen. A target off to the side is scrolled to sideways.

A `drag` can go from one end of such a list to the other: the list is scrolled with the button held. With a finger both ends have to show at once.
