---
"@humanjs/playwright": patch
---

A recording of a browser that is zoomed shows the whole page.

This is about pages as big as their window: `viewport: null`, or a browser that was attached to. Playwright cuts a screenshot out by the size of the page in CSS pixels, which in a zoomed browser are not the pixels of the window. At 125% the right and the bottom were missing from the video, cursor included, and at 80% there was a blank margin.

In Chromium, frames of such a page are now what the window shows, at its full size. They are never off while the page scrolls either, whatever scrolls it, so there the scroll does not wait for them. A screenshot that the flow takes meanwhile, of the whole page or of an element, does not end up in the recording. One with a `clip` still can: fewer than one in a hundred leave a frame that is off.

You may notice two things in these recordings. The text caret is there, and blinks. And text shows as it does on screen while its font is still loading. Playwright hides the first and waits for the second, and still does for pages with a viewport of their own, and in Firefox and WebKit.
