---
"@humanjs/mcp": patch
---

`human_screenshot` no longer shows a page in its normal colors while forced colors are emulated.

From Chromium 159 on, an image larger than the window (`fullPage: true`, or a tall element) comes out without them, and so does every later one of that page. The tool now notices, says so instead of returning that image, and puts the page back in forced colors. A screenshot of the viewport shows them, so the way to see a long page is to scroll between captures. Nothing changes without forced colors, or in a browser that keeps them.
