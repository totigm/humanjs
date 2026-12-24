---
"@humanjs/cli": minor
---

Add `humanjs compare <url>` — the side-by-side, generated for your own site.

Records the same tour twice, once as straight Playwright and once humanized, and stacks them horizontally into one video:

```bash
npx @humanjs/cli compare https://your-app.com --record before-after.mp4
```

The robotic lane is not a caricature of bad automation — it is `speed: 'instant'`, the documented mode that bypasses humanization entirely. Both lanes run the identical tour and end it on the same link, so the only variable on screen is the motion, and no timing math is reimplemented to fake the comparison. If something has covered that link by the second lane, a cookie banner for one, the lane ends without the hover after two seconds and the video is still made.

The lanes rarely last the same time, which is the message rather than a problem: the shorter one is extended by holding its final frame, so the robotic side sits frozen while the other is still working. The summary names the ratio.

`--record` takes an `.mp4`, a `.webm` or a `.gif` made to be embedded: a palette of its own, 15 frames a second and at most 1200 pixels of width. The file appears when it is complete, so a run that is interrupted leaves the previous one.

Lane labels are painted by the browser rather than burned in with ffmpeg's `drawtext`, which needs a font file present on the host and fails differently on every machine. They work under a strict Content Security Policy, and the page's own policy stays in force, so what is compared is what its visitors get.
