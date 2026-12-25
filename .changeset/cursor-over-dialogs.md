---
"@humanjs/playwright": patch
"@humanjs/recorder": patch
---

The cursor overlay shows over dialogs, popovers, and elements in full screen.

The browser draws those above the whole page, so the cursor, its click ripple, and the touch contact went under them: a recording of a flow through a native `<dialog>` lost its cursor for as long as the dialog was open. They stay on top now, dialogs inside web components with an open shadow root included.
