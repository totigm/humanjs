---
"@humanjs/playwright": patch
"@humanjs/generator": patch
---

Recorded text stays text in exported code.

`toPlaywright()`, `toHumanJS()` and the generator's exports now treat every recorded string as data, including the type of an action they do not recognise, which used to go into a comment as it was. The generator also accepts only the actions its own recorder sends, rebuilt from their known fields.

A step marked secret is now rendered by the code generator itself, as `fromEnv('APP_PASSWORD')` with a small helper that fails by name when the variable is not set. It no longer gets a derived `toHaveValue`, which would print the secret when it failed.

Step labels typed into the generator's dashboard appear in the exported code, as a comment above the step and as the title of the `test.step` they open. They were documented, and dropped.
