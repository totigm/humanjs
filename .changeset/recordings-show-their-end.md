---
"@humanjs/playwright": patch
---

A recording shows how the flow ended.

The last picture used to be the one that was under way when the flow ended. If the page changed after that one was asked for, as it does when a click opens another page, the recording ended on what was there before. Now there is one more picture at the end, so `human.record()` returns later by the time of one screenshot: about 30 ms on an ordinary page.

A picture from just before the end could also be missing from the video or the GIF. Now it is in the file, which can be about one frame longer than the recording for it.

A video or a GIF shows up to as many different pictures a second as its frame rate. It was 25 at most, so at 30 frames a second one picture in six was left out when the page never stood still.
