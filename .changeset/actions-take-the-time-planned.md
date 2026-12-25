---
"@humanjs/playwright": minor
---

Actions take the time the personality plans for them.

Every mouse move, key and wheel turn is a round trip to the browser, and that time was added on top of the pauses in between. Steps now run against the clock, making up at most 50ms: after a page froze, the rest of a text is not typed in one burst. With `careful`, a 1000px mouse move planned at 594ms took 830ms and now takes 610ms; a 900px scroll planned at 2.3s took 2.9s and now takes 2.3s.

**Motion is a little faster than it was**, most visibly when scrolling. To keep the pace of an earlier version, raise the personality's `speed`: `{ extends: 'careful', speed: 1.3 }`. A browser handles one mouse move per frame, so the quickest moves of the `fast` preset still take around 430ms, longer than planned.
