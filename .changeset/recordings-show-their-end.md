---
"@humanjs/playwright": patch
---

A recording always shows how the flow ended.

The last picture used to be the one that was under way when the flow ended. If the page changed after that one was asked for, as it does when a click opens another page, the recording ended on what was there before. Now there is one more picture at the end, so `human.record()` returns later by the time of one screenshot: about 30 ms on an ordinary page.

A picture from just before the end could also be missing from the video or the GIF. It now gets a moment of its own, for which the file can be a little longer than the recording: up to a tenth of a second at the usual frame rates.
