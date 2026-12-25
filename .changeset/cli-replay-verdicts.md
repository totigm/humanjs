---
"@humanjs/cli": minor
---

`humanjs replay` does not mark a step as passed unless it performed it.

Steps with nothing to replay, such as a masked password, are printed as skipped with the reason and counted apart in the summary: `PASS  11 of 12 steps, 1 skipped`. A run in which nothing was performed fails.

A timeline with uploads needs the new `--upload-dir <dir>`. Files are looked up by name in that folder and nowhere else, and the command stops before opening a browser when the flag or a file is missing. Files that are not timelines, come from a newer version, or have an unknown action or a missing param are rejected at the same point.

A step marked with `"secret": "APP_PASSWORD"` types what that environment variable holds, once you allow it with `--secret APP_PASSWORD`. A timeline that asks for a variable you did not name stops before the browser opens.

The page has the size the timeline was recorded at, unless you pass `--viewport`.
