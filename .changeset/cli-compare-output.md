---
"@humanjs/cli": patch
---

`compare` works on sites with a strict Content Security Policy, and writes GIFs worth embedding.

- The lane labels are added in a way that policies do not cover. The page's own policy stays in force, so what is compared is what its visitors get.
- A `.gif` has a palette of its own, 15 frames a second and at most 1200 pixels of width.
- `--record out/clip.mp4` creates `out/`, before recording rather than after.
- The two lanes are encoded as fast as possible, since they are read once and deleted, and the final video at the quality of any other `--record`.
