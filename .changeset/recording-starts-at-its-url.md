---
"@humanjs/playwright": minor
"@humanjs/recorder": patch
---

A recording knows the page it started on.

`record({ url })` opened the page before the recording began, so the timeline, the exported test and the exported script all left that step out and started on an empty page. It is now their first step. The video is as before: it starts with the page loaded.

`human.record()` takes the same option:

```ts
const rec = await human.record({ url: 'https://example.com' }, async () => {
  await human.click('#start');
});
```
