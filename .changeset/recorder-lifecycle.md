---
"@humanjs/recorder": patch
---

`record()` closes what it opens, and lets go of what it borrows.

If the page could not be opened, because of a bad context option for instance, the browser it had just launched stayed running. It is now closed before the error reaches you.

With `cdpUrl`, `record()` now disconnects from your browser when it is done. The browser, its tabs and its logins stay as they are; what goes away is the connection, which kept a finished script from exiting, and the cursor overlay, which stayed on the page until it was reloaded.
