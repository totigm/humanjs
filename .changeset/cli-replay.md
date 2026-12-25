---
"@humanjs/cli": minor
---

Add `humanjs replay <timeline.json>`.

`replayTimeline` has returned per-step pass/fail since the recorder shipped, but nothing outside the library could reach it. `replay` exposes it and **exits 1 on the first failed step**, naming the step that broke — so a recorded `.json` becomes a regression check that drops into CI with no test framework and no code:

```bash
humanjs demo https://app.example --record flow.json
humanjs replay flow.json --headless
```

The personality, speed and seed the timeline was captured with are reused unless overridden. A run recorded as `distracted` replays differently under `careful`.

A step that opens a page fails when the site answers with an error page, which a browser on its own takes for any other page.

A step is not marked as passed unless it was performed. Steps with nothing to replay, such as a masked password, are printed as skipped with the reason and counted apart in the summary: `PASS  11 of 12 steps, 1 skipped`. A run in which nothing was performed fails.

A timeline with uploads needs `--upload-dir <dir>`. Files are looked up by name in that folder and nowhere else, and the command stops before opening a browser when the flag or a file is missing. Files that are not timelines, come from a newer version, or have an unknown action or a missing param are rejected at the same point.

A step marked with `"secret": "APP_PASSWORD"` types what that environment variable holds, once you allow it with `--secret APP_PASSWORD`. A timeline that asks for a variable you did not name stops before the browser opens.

The page has the size the timeline was recorded at, unless you pass `--viewport`.

`--timeout <ms>` applies to every step. Playwright's 30s default makes a failing step take 32 seconds to report something it knew in two.
