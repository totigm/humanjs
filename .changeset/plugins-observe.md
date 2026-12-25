---
"@humanjs/playwright": minor
"@humanjs/core": minor
---

Plugins observe: a hook that throws never changes what an action does or reports.

An error in `beforeAction`, `afterAction` or `onError` used to reach the action. A click that had landed was reported as failed and written to the timeline twice, the plugins after the broken one were not called, and an error in `onError` replaced the one that mattered. Now the action goes on and returns or throws what it would have, it is recorded once, and every other hook still runs. The first error from each hook is reported as a console warning that names the plugin and the hook. An error in `install` still fails `createHuman`.

`afterAction` gets what the action found out: `result.value` is the `ScrollResult`, `ReadResult` or `ClickResult` of a `scroll`, `read` or click. It is absent for every other action, and never contains text that was typed, pasted or read.

The docs now say what hooks receive. They promised a `words` param on reads and a scroll result that never arrived, and said that `sleep` fires no events, which it does.

**On upgrade:** a `beforeAction` that throws no longer prevents the action. To stop a run on what a plugin sees, keep it in the plugin and check it from the script.
