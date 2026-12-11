---
'@humanjs/mcp': patch
---

Recover when the browser window is closed or the browser quits. The next tool call relaunches the browser or opens a fresh page, so it no longer fails with "Target page, context or browser has been closed" until `human_restart_browser` is called. A lost named session reports that it must be recreated.
