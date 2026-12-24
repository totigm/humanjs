---
"@humanjs/playwright": patch
---

A recording no longer flickers while the page scrolls.

A screenshot is of the place the page was at when it was asked for. When the scroll moved on before it was taken, everything in the frame was off by the length of the step, fixed headers included, with a blank strip at the top or the bottom. During `human.scroll()` that was anywhere from a third of the frames to nearly all of them, depending on the browser.

Now the scroll and the screenshots take turns. The scroll ends where it would have, and does not take longer; while a video is being recorded it gets there in fewer, longer steps, about 15 to 20 a second with a wheel. The same goes for the scroll that brings a target into view before a click or a drag, and for a finger's swipe. Nothing changes when no video is recorded, and with the mouse a seeded session goes on the same way either way.

A page that jumps by itself, to an anchor for instance, has its frame taken again. While a page keeps moving by itself (`page.mouse.wheel()`, `scroll-behavior: smooth`, a smooth-scrolling library), most frames are still off.
