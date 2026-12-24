---
"@humanjs/playwright": patch
"@humanjs/generator": patch
---

Passwords stay out of recordings in the cases that slipped through.

`human.record()` decided whether a field was a password before the action ran, and recorded the value anyway when it could not tell within a second. A password field that took longer to appear had its value written to the timeline and to exported code. The decision is now made with the field found and focused, right before the text goes in. It also recognises a field reached through its label, and one a "show password" toggle has turned into plain text when the page declares `autocomplete="current-password"` or `"new-password"`. When the field cannot be inspected, the value is left out.

In the generator, a field that was ever a password stays masked after such a toggle, and so does the field a page puts in its place to show it. Fields declared as a one-time code or a card number are masked too, and tabbing through a masked value in the dashboard no longer turns it into an empty one.

If you have committed a timeline or a spec recorded against a login form, check it for the password.
