---
"@humanjs/playwright": patch
---

Video and GIF exports are correct in the cases where they were not, and a GIF no longer needs gigabytes of memory.

- **`.mp4` works at any size.** H.264 only accepts even sides, so a viewport such as 375×667 failed after the whole session. The last column or row of pixels is now left out; the rest is untouched.
- **`toVideo()` uses the quality the recording was made with.** It always used `'high'`, so a `'fast'` recording got the slow encode and a `'lossless'` one lost quality. `toVideo(path, { quality })` still wins. If you recorded with another quality and relied on the `'high'` encode, ask for it there.
- **The file lasts as long as the recording did**, with the bundled ffmpeg 6 and with a recent one from your system alike, and plays at the frame rate it was captured at instead of 25.
- **A recording that starts by navigating keeps its frames.** Chromium drops a screenshot that a navigation overtakes, or never answers it. The capture waited 30 seconds for it, without taking any other, so a short recording could end with no frames at all. The first picture is now taken before your callback starts, the capture moves on from a stuck one after half a second (longer on a page that is slow), and it takes the last picture again if that was the one that got lost.
- **"Dropped frames" counts only real losses.** A screenshot that a navigation or the end of the recording overtakes was of a page that is gone, and is no longer reported.
- **A page can change size while it is recorded.** The part before a `setViewportSize()`, or before you resized the window, was missing from an `.mp4` without a word, and a GIF failed. The video now has room for the largest size, with each one shown whole, at its own scale and in the middle.
- **An export replaces a file only when it is finished.** One that failed or was interrupted left a short file that plays, or an empty one, where a good one may have been.
- **Any filename works**, also one with a colon such as `take:1.mp4`, which ffmpeg took for a protocol.
- **A GIF keeps the colours of its last scene.** Whatever appeared near the end and stayed on screen was left out of the palette and drawn in the nearest colours from earlier on.
- **Memory.** `toGif()` held every frame uncompressed until the palette was ready. It now goes over the frames twice instead: on a one-minute recording at 1920×1080, ffmpeg's peak went from 8.0 GB to 0.14 GB, in about the same time.
