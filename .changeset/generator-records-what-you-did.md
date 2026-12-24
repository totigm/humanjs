---
"@humanjs/generator": minor
---

The recorder writes down what you did, so that replaying it ends in the same place.

**Typing**
- One step per field, with what the field ended up holding. Pausing halfway used to add a second step that typed everything again. The click that enters the field is part of that step, which clicks it on replay: two clicks closed the lists that open on the first.
- A field that already had text gets a `clear` first. A paste is a `paste`, not a shortcut plus the text.
- Enter in a textarea or an editor is a line of the text, unless the page uses it to send. That holds for editors that make their own lines, as the ones built on ProseMirror, Quill or Lexical do.
- Text with a tab, or with a line that was not started with Enter alone, is a `paste`, so that replaying it does not leave the field or send the message.
- A field the page empties as you go, such as one for tags, gets a step each time.
- The keys that choose a word in an input method belong to the text.

**Clicks**
- A click goes to the element you clicked, unless it is part of a button, a link or another control. It used to go to any ancestor with a `role`, a whole dialog included.
- Clicks the browser makes by itself are no longer extra steps: Enter in a form, a label clicking its field, a checkbox. A styled checkbox is checked through its label.
- Clicking a button several times quickly records every click, and a click that leaves the page at once is kept. Two on the same thing are a `doubleClick`.
- Lists and menus that react to the press are recorded: the button that opens one, and the option that goes away as it is chosen. So are the keys that move in them, and Shift+Tab.
- A click with a hand that moves a little is a click, not a drag.

**Selectors**
- Accessible names are computed the way Playwright computes them, so `role=link[name="Title Desc"]` finds the card it was recorded on.
- The first selector offered finds that element and no other. The second "Delete" of a list no longer gets the selector of the first.

**More of the page**
- Fields, buttons and panels inside web components, tabs the page opens on its own site, sliders, and the value of date, time, month, week and color fields.
- Scrolling a panel is recorded inside that panel. It used to scroll the page. Pages that smooth the wheel are recorded where they end up.
- A drag that starts and ends on one element records where the pointer went, and drags have a selector picker for each end.
- Choosing a file adds an `upload` step for you to complete with its path.

Steps that cannot be replayed yet say so, in the dashboard and as a comment in the export: the ones in an iframe or another tab, clicks with a key held, and uploads without a path. A run leaves them out.
