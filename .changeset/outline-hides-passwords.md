---
"@humanjs/playwright": patch
---

`human.outline()` no longer includes passwords, one-time codes or card numbers.

The outline gives the current value of every text field, and that included these. They now read `••••••••`, also where an element takes its name from what is inside it (a table row, a button). It goes by the field's type, and by its `autocomplete`: `current-password`, `new-password` (which covers a "show password" toggle that turns the field into plain text), `one-time-code`, `cc-number` and `cc-csc`. Fields inside open shadow roots are covered.
