---
"@humanjs/playwright": minor
---

`@humanjs/playwright` no longer installs ffmpeg.

Only video and GIF export need it, and it came with every install: a 45–80 MB binary under the GPL, for people who wanted `click` and `type`. It is now looked up when an export starts, in this order:

1. `FFMPEG_PATH`, the path of an ffmpeg binary;
2. `ffmpeg-static`, if it is installed next to this package;
3. `ffmpeg` on the `PATH`.

**What you have to do**

- You call `toVideo()` or `toGif()` on a recording made with `human.record()` or `recordReplay()`, from `@humanjs/playwright` directly: install it yourself, with `npm install ffmpeg-static`, or have an ffmpeg by one of the other two routes. With pnpm, also run `pnpm approve-builds` once, because pnpm does not run the script that downloads the binary until you allow it.
- You use `@humanjs/recorder`, `@humanjs/cli`, `@humanjs/mcp` or `@humanjs/generator`: nothing. They depend on `ffmpeg-static` themselves.
- You do not export video or GIFs: nothing, and your next install is smaller.

When there is none, the export fails and says which of the three to do. `FFMPEG_PATH` was already in the old error message, but nothing read it; now it works. The new `resolveFfmpeg()` returns the binary an export would use or throws that same error, for finding out before a long recording instead of after it.
