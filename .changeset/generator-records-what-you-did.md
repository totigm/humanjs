---
"@humanjs/generator": minor
---

The recorder writes down what you did, so that replaying it ends in the same place.

**Typing**
- One step per field, with what the field ended up holding. Pausing halfway used to add a second step that typed everything again.
- A field that already had text gets a `clear` first. A paste is a `paste`, not a shortcut plus the text.
- Enter in a textarea is a line of the text, unless the page uses it to send.

**Clicks**
- A click goes to the element you clicked, unless it is part of a button, a link or another control. It used to go to any ancestor with a `role`, a whole dialog included.
- Clicks the browser makes by itself are no longer extra steps: Enter in a form, a label clicking its field, a checkbox. A styled checkbox is checked through its label.
- Clicking a button several times quickly records every click, and a click that leaves the page at once is kept.

**Selectors**
- Accessible names are computed the way Playwright computes them, so `role=link[name="Title Desc"]` finds the card it was recorded on.
- The first selector offered finds that element and no other. The second "Delete" of a list no longer gets the selector of the first.

**More of the page**
- Fields and buttons inside web components, sliders, and the value of date, time, month, week and color fields.
- Scrolling a panel is recorded inside that panel. It used to scroll the page.
- A drag that starts and ends on one element records where the pointer went, and drags have a selector picker for each end.
- Choosing a file adds an `upload` step for you to complete with its path.

Steps that cannot be replayed yet say so, in the dashboard and as a comment in the export: the ones in an iframe or another tab, uploads without a path, and fields with a picker of their own.
