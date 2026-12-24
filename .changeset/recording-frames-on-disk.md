---
"@humanjs/playwright": patch
---

Recording uses less disk and memory, and leaves nothing behind when it is interrupted.

- A frame identical to the one before it is not stored again, so pauses and dwells no longer fill the disk.
- When the disk cannot keep up, the frame rate drops. Frames used to queue in memory, at up to 15 MB each.
- The temp directory is registered for removal as soon as the capture starts, not when the recording is finished, and names the process it belongs to. If that process is killed, as Ctrl-C does, the next recording on the machine deletes it. Directories left by earlier versions do not say whose they are and are not touched: look for `humanjs-capture-*` in your temp directory once and delete them.
