---
"@humanjs/cli": minor
---

Add `humanjs replay <timeline.json>`.

`replayTimeline` has returned per-step pass/fail since the recorder shipped, but nothing outside the library could reach it. `replay` exposes it and **exits 1 on the first failed step**, naming the step that broke — so a recorded `.json` becomes a regression check that drops into CI with no test framework and no code:

```bash
humanjs demo https://app.example --record flow.json
humanjs replay flow.json --headless
```

The personality, speed and seed the timeline was captured with are reused unless overridden. A run recorded as `distracted` replays differently under `careful`, and `replayTimeline` on its own always starts from `careful`/`human`.

A step that opens a page fails when the site answers with an error page, which a browser on its own takes for any other page.

`--timeout <ms>` applies to every step. Playwright's 30s default makes a failing step take 32 seconds to report something it knew in two.
