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
- `human.type` and `human.paste` put the text after what the field already holds. In the humanized speeds it landed wherever the click fell, which in a field full of text was in the middle of it and depended on the seed; in instant mode it landed at the start. A page that selects a field's content when it is entered, or an input mask that places the caret, still has its way.
- `human.type` and `human.paste` can set `date`, `time`, `month`, `week`, `datetime-local` and `color` inputs, with the value written as HTML writes it (`'2026-02-02'`). Keys typed into a date go to its day, month and year one at a time, and came out as another date. A value the field cannot take is an error, and leaves the field as it was.

`planTypeKeystrokes` in `@humanjs/core` plans one keystroke per character a reader sees. Plans for text without emoji or combining characters are the same as before.

**On upgrade:** in `speed: 'instant'`, typing into a filled field used to put the text in front, and typing over a selection made with `selectText` replaced it. Both now add to the end, as in the other speeds. `clear` the field first to replace what it holds.
