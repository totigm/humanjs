---
"@humanjs/recorder": minor
---

`record()` can record in a window of the browser you already have open.

```ts
await record({ output: 'dashboard.mp4', myBrowser: true }, async (human) => {
  await human.goto('https://app.example.com/dashboard');
});
```

Pass `true`, or the name of the browser if several are open (`'chrome'`, `'dia'`, …). **Your script acts with your accounts there**, and the recording shows what is on your pages. Whoever connects can reach your whole profile, and not only one site. The first time you tick a checkbox at `chrome://inspect/#remote-debugging`, and your browser asks for permission when the script connects. It needs Chrome 144 or a browser made from it.

**`cdpUrl` now records in a window of its own, and needs Playwright 1.61.** It used to take the first tab of that browser and draw its cursor in all of them. Your tabs are now left alone, and the window is closed at the end. A script that relied on finding a page already open there has to open its address with `url` or `human.goto()`. `context` no longer applies to it.
