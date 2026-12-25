---
"@humanjs/playwright": minor
---

`replayTimeline` reports what it did not do, and runs the way the recording did.

- **`skipped` is a new step status**, with a `reason`, and the result counts them in `skipped`. A masked password, a read recorded only as a word count, a step that failed while recording and an action type this version does not know were all reported as `pass` without anything having happened. If you `switch` over a step's status, add the case.
- **Settings come from the timeline.** `personality`, `speed` and `seed` are the recorded ones unless you pass others. They used to be `careful`, `human` and no seed, whatever the recording said, so a timeline recorded at `speed: 'instant'` now replays instantly: pass `speed: 'human'` to watch it. The clip `recordReplay` returns is stamped with the settings it really used.
- **Secrets replay.** A `type` or `paste` step with `params.secret` reads its text from that environment variable, as exported code does, and fails naming it when it is not set. The replay reads only the variables you list in `secrets: ['APP_PASSWORD']`, and does not start when the timeline asks for another. `timelineSecrets(timeline)` says which ones it asks for.
- **`parseTimeline(json)` is new.** It checks a timeline that comes from a file and says which event is wrong and why. It rejects unknown action types, missing or mistyped params, and files written by a newer version of the format.
- **A page that is closed during a pause fails the replay.** With a pause at the end, a browser that had quit in the middle of it was reported as `pass`. So was a check of the URL after the page was gone.
- The events are copied when the run starts, so changing your list meanwhile does not change the run.
