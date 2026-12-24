---
"@humanjs/mcp": minor
---

Actions fail in seconds, not half a minute, and tell the agent when the page moved under them.

With `@humanjs/playwright`'s actions now committing through Playwright's actionability checks, a click on a target behind a cookie banner fails instead of reporting success. In the MCP server that failure took Playwright's default 30s to arrive. Actions now wait at most `HUMANJS_ACTION_TIMEOUT` (default 5000ms; `0` for no limit) and then return Playwright's error, which names what was in the way. Navigation keeps a 30s minimum.

When a target moves while the cursor is on its way to it, the cursor follows it and the tool result gains a line:

```
clicked #save
note: the target moved 60px down while the cursor was on its way to it. The page was still settling, so a screenshot taken before this action may no longer match it — take a fresh one before acting on coordinates.
```

Applies to `human_click`, `human_rightClick`, `human_doubleClick`, `human_hover`, `human_move`, `human_drag`, `human_type`, `human_paste`, `human_clear`, `human_selectText`, `human_check` and `human_uncheck`. The server instructions tell the agent what both mean.
