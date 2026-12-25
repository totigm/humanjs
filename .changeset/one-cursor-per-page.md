---
"@humanjs/playwright": patch
---

The cursor overlay shows one cursor.

- A page has one, however many times it is installed. Installing it on a context and then creating a session on one of its pages drew two cursors and two click ripples after each navigation. The first install stays, with its options.
- An iframe shows none until the pointer enters it, and the page's own hides while it is in there. That holds for one that opens under a pointer at rest, as a payment dialog does. Every ad and payment form used to have an arrow parked in its corner, in recordings too.
