---
"@humanjs/recorder": patch
---

`record()` closes what it opens, and lets go of what it borrows.

If the page could not be opened, because of a bad context option for instance, the browser it had just launched stayed running. It is now closed before the error reaches you.

With `cdpUrl`, `record()` now disconnects from your browser when it is done. The browser and its logins stay as they are, and a finished script exits: the connection used to keep it running.
