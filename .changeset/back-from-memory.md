---
"@humanjs/playwright": patch
---

`goBack()`, `goForward()`, `waitForURL()` and `waitForLoadState()` work in a browser that keeps pages in memory.

Chrome shows a page you go back to as it was, without loading it again. Playwright starts its own browsers with this switched off, but not one you attach to: there, going back showed the page and then failed at the timeout, waiting for a load that never came.
