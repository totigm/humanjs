---
"@humanjs/cli": patch
---

`demo` and `compare` now end the tour on a link that is actually on screen, instead of the first one in the document.

The tour finishes by drifting the cursor over a link. It picked `a[href] >> nth=0`, which on most real sites is a skip-to-content anchor parked off-screen, or a header logo that scrolled away three passes earlier. The cursor was sent to a point outside the viewport, nothing was hovered, and the run reported success.

Humanized hovers are now checked the way Playwright's own are, so that same pick fails loudly — on any Docusaurus site, for one. The tour now looks for the first link, button or `role="button"` that is fully inside the viewport and passes a trial hover, and skips the hover if there is none (a page behind a modal).

`compare` hands the first lane's pick to the second, so both lanes still do exactly the same thing even if their scrolling leaves the page in slightly different places. If something has covered it by then, a cookie banner for one, that lane ends without the hover after two seconds and the video is still made.
