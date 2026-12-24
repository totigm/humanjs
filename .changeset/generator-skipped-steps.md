---
"@humanjs/generator": minor
---

The dashboard's **Run** shows a step it had nothing to replay for, such as a masked password, as skipped, with the reason on hover, instead of a green check mark.

A step marked as a secret takes its text from the environment variable when you press **Run**, as the exported test does, and fails naming the variable when it is not set.

Exported specs add a `toHaveValue` only where it is known to hold: for text that went into an empty field, with what the field held afterwards. It used to follow every typed text, also into a field that already had a value or that the page reformats. Add the assertions you want with **+ assert**.
