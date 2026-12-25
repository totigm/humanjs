---
"@humanjs/playwright": minor
"@humanjs/core": minor
---

Keys reach the page the way a keyboard sends them, at every speed.

- `human.press('a')` types `a`. It typed `A`.
- In a chord, a letter is lower-case unless `Shift` is part of it: the page sees `event.key === 's'` for `Mod+S`, so shortcut handlers that compare with `'s'` fire. `press('Mod+S')` is still how to write it.
- The plus key works: `press('+')`, `press('Mod++')`.
- A `human.press` right after another key waits for as long as the personality takes between two keys. Two of them arrived in the same instant, and a page that handles the first a moment later, like a select that moves its highlight, had the second act on what was there before. Not in `speed: 'instant'`. The gaps have a stream of their own, so seeded runs keep their draws.
- `human.type` types an emoji as one character. It was sent in halves.
- A line break is one press of Enter however it is written, and a tab is the Tab key, in `speed: 'instant'` too. Instant mode pressed Enter twice for `\r\n`, and put a tab character in the field where the other speeds moved to the next one.
- `human.type` and `human.paste` put the text after what the field already holds. In the humanized speeds it landed wherever the click fell, which in a field full of text was in the middle of it and depended on the seed; in instant mode it landed at the start. A page that selects a field's content when it is entered, or an input mask that places the caret, still has its way.
- `human.type` and `human.paste` can set `date`, `time`, `month`, `week`, `datetime-local` and `color` inputs, with the value written as HTML writes it (`'2026-02-02'`). Keys typed into a date go to its day, month and year one at a time, and came out as another date. A value the field cannot take is an error, and leaves the field as it was.
- `human.type`, `human.paste` and `human.clear` click the field at every speed. Instant mode did not, and could report text it had typed nowhere: into a field that was covered or disabled, or through an element that hands the focus on to the field. The first two now fail like the click does, and the last one works. A read-only field is an error at every speed.
- The target of those three can be the `<label>` of a field, or part of a rich-text editor. The text goes after what the field, or that part, already holds, and `clear` empties no more than that part.
- `human.clear` empties a date, time or color input at every speed. The humanized ones cleared one part of a date and left the rest.
- An error from any of them does not contain the text that was being typed, in what is thrown, in what plugins receive or in a recorded timeline.

`planTypeKeystrokes` in `@humanjs/core` plans one keystroke per character a reader sees. Plans for text without emoji or combining characters are the same as before.

**On upgrade:** in `speed: 'instant'`, typing into a filled field used to put the text in front, and typing over a selection made with `selectText` replaced it. Both now add to the end, as in the other speeds. `clear` the field first to replace what it holds. The page also gets a click before the keys, and a field that cannot be clicked or is read-only fails the action instead of staying as it was.
