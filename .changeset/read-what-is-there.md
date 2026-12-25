---
"@humanjs/playwright": minor
---

`human.read` fails when there is nothing to read, and takes the time it planned.

- A target that is missing, or that matches several elements, throws Playwright's own error. It used to count as zero words and return at once.
- The text of an SVG is read too.
- The cursor sweeps only the lines that are on screen, not ones below the fold or scrolled out of their container. In an iframe, too, it goes over the text; it went to the same spot counted from the corner of the page.
- Its moves are limited to what fits in the read: one per frame. A table of 75 cells, planned as a 33 second read, took 75 seconds, because every cell got 60 moves. It takes 33 now. Where there is no time for a proper sweep of every line, some are skipped.

Seeded scans are unchanged for text that is on screen and has time for all its moves, which is most prose at the default speed. Where either limit applies the scan is another one, and everything after it in the run stays the same.
