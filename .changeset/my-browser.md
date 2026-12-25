---
"@humanjs/playwright": minor
---

Work in a window of the browser you already have open.

```ts
const { page, close } = await openInMyBrowser();
```

It opens a window of its own in your browser, with your logins and your extensions, and closes it at the end. Your own tabs are not read, changed or closed, and Playwright does not even know about them. The first time you tick a checkbox at `chrome://inspect/#remote-debugging`, and your browser asks for permission whenever something connects: what connects can reach your whole profile. HumanJS says what to do while it waits.

`connectToMyBrowser()` keeps the connection, to open several windows and be asked once. `parseMyBrowserName()` reads a browser name that somebody typed. Pass `cdpUrl` for a browser you started yourself.

It needs Chrome 144 or a browser made from it, and Playwright 1.61. The rest of the package still works from Playwright 1.49 on. The package now depends on `ws`, which is loaded when you connect and not before.
