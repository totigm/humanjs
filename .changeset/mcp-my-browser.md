---
"@humanjs/mcp": minor
---

The agent can work in the browser you already have open, with your logins.

Set `HUMANJS_MY_BROWSER=true` in the MCP config, or the name of the browser if several are open (`chrome`, `dia`, `edge`, …). The agent gets a window of its own there. It does not read, change or close your tabs, the visible cursor is only in its window, and it closes that window at the end. Your browser stays open.

**The agent acts with your accounts there**, so it is off by default, and only the config turns it on: no tool can. Your browser asks for your permission as well, once each time the server connects.

- The first time, you tick a checkbox at `chrome://inspect/#remote-debugging`. While something is missing, the agent gets the steps to pass on to you, and goes on where it was when you are done.
- The window keeps its size, so `human_set_viewport` and `HUMANJS_VIEWPORT` do nothing there, and the answer says so.
- Screenshots match the coordinates that `human_click` takes, whatever the zoom of your browser and the pixels of your screen. The exception is while a video is being recorded: in a zoomed browser `human_screenshot` then fails, and says so.
- `human_browser_info` tells which browser is in use, and whether it is connected.

It needs Chrome 144 or a browser made from it.

**`HUMANJS_CDP_URL` now works in a window of its own.** Until now it took the first tab of that browser and drew its cursor in all of them. Your tabs are left alone, and closing the session closes the window and keeps the connection. An agent that relied on finding a page already open there has to open its address with `human_goto`. `human_set_viewport` used to change the size of the page there. It does nothing now, because the window keeps its size, and the answer says so.
