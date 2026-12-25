---
"@humanjs/playwright": minor
"@humanjs/recorder": minor
---

`recording.save(path)` writes a recording in the format its filename asks for.

```ts
await recording.save('checkout.mp4');     // video (.webm too)
await recording.save('checkout.gif');
await recording.save('checkout.json');    // timeline
await recording.save('checkout.spec.ts'); // Playwright test (.test.ts too)
await recording.save('checkout.ts');      // HumanJS script
```

`record({ output })` in `@humanjs/recorder` uses it, so `output` now takes all of those and not only video and GIF. For the ones that are written from the action log it captures no frames. An extension that is not supported, or a missing ffmpeg, is reported before a browser is opened; it used to surface after the session, and take the recording with it.

`@humanjs/playwright` also exports `resolveRecordingFormat(path)` and `recordingNeedsFrames(format)`, the rule behind it.
