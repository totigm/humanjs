---
"@humanjs/playwright": patch
"@humanjs/generator": patch
"@humanjs/skill": patch
---

Passwords stay out of recordings in the cases that slipped through.

`human.record()` decided whether a field was a password before the action ran, and recorded the value anyway when it could not tell within a second. A password field that took longer to appear had its value written to the timeline and to exported code. The decision is now made with the field found and focused, right before the text goes in. It also recognises a field reached through its label, and one a "show password" toggle has turned into plain text when the page declares `autocomplete="current-password"` or `"new-password"`. When the field cannot be inspected, the value is left out.

The text is also followed to the end. `human.type('#user', 'ada\tsecret')` goes on into the next field, and a page can move the focus by itself, on Enter or once a field is full. If any of the fields it went into holds a password, none of the text is recorded.

Fields declared as a one-time code or a card number (`autocomplete="one-time-code"`, `"cc-number"`, `"cc-csc"`) are masked as well. An exported flow that fills one now has a blank to complete, as it has for a password.

In the generator, a field that was ever a password stays masked after such a toggle, and so does the field a page puts in its place to show it. The same fields are masked by `autocomplete`, and tabbing through a masked value in the dashboard no longer turns it into an empty one.

If you have committed a timeline or a spec recorded against a login form, check it for the password, and for the text of a step that typed a user name and a password in one go.
