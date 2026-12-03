---
"@humanjs/playwright": patch
---

Report dropped frames once, in one line, instead of a stack trace each.

A recording survives a failed screenshot — it drops that frame and carries on — but it used to announce each one with the full Playwright error: about twenty lines of call log and stack for something nobody can act on. A page that missed a frame now and then buried the output of a run that had, in fact, succeeded.

The capture now counts what it loses and says so once, when it finishes:

```
humanjs capture: dropped 2 of 412 frames (page.screenshot: Protocol error (Page.captureScreenshot): Unable to capture screenshot). The recording is otherwise complete; set HUMANJS_DEBUG=1 to see each failure.
```

A run that lost nothing prints nothing. `HUMANJS_DEBUG=1` brings back the full error for every lost frame, for chasing a page that drops more than it should. Frames lost to a failed write are counted the same way.

What is still reported immediately, and still loudly: ten consecutive failures stop the capture and say the recording ends early, and exporting a recording with no frames at all still throws.
