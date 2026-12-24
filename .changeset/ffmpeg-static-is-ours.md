---
"@humanjs/recorder": patch
"@humanjs/mcp": patch
"@humanjs/generator": patch
---

Depend on `ffmpeg-static` directly, now that `@humanjs/playwright` does not bring it. Video and GIF export work as before, with nothing to install.
