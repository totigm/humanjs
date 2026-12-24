---
"@humanjs/playwright": minor
"@humanjs/core": minor
---

Keys reach the page the way a keyboard sends them, at every speed.

- `human.press('a')` types `a`. It typed `A`.
- In a chord, a letter is lower-case unless `Shift` is part of it: the page sees `event.key === 's'` for `Mod+S`, so shortcut handlers that compare with `'s'` fire. `press('Mod+S')` is still how to write it.
- The plus key works: `press('+')`, `press('Mod++')`.
- `human.type` types an emoji as one character. It was sent in halves.
- A line break is one press of Enter however it is written, and a tab is the Tab key, in `speed: 'instant'` too. Instant mode pressed Enter twice for `\r\n`, and put a tab character in the field where the other speeds moved to the next one.

`planTypeKeystrokes` in `@humanjs/core` plans one keystroke per character a reader sees. Plans for text without emoji or combining characters are the same as before.
