---
"@humanjs/playwright": patch
---

`human.outline()` no longer includes the value of password fields.

The outline gives the current value of every text field, and that included passwords. They now read `••••••••`, as on screen, also where an element takes its name from what is inside it (a table row, a button). Fields inside open shadow roots are covered, and so is a field with `autocomplete="current-password"` or `"new-password"` that a "show password" toggle has turned into plain text.
