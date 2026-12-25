---
"@humanjs/playwright": patch
---

Actions scroll in a page that is as big as its window.

With `viewport: null`, and in a browser you attach to, Playwright does not know the size of the page, and HumanJS took that as "nothing to scroll to": the page jumped to an element below instead of scrolling to it, and a drag to a target further down was dropped outside the window. The size is now read from the page.
