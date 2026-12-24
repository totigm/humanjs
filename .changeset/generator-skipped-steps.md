---
"@humanjs/generator": minor
---

The dashboard's **Run** shows a step it had nothing to replay for, such as a masked password, as skipped, with the reason on hover, instead of a green check mark.

A step marked as a secret takes its text from the environment variable when you press **Run**, as the exported test does, and fails naming the variable when it is not set. Editing the steps during a run no longer changes what is being replayed.

Exported specs no longer add a `toHaveValue` after every typed text: it did not hold for a field that already had a value, or that the page reformats. Add the assertions you want with **+ assert**.
