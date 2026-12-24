---
"@humanjs/playwright": minor
---

`human.cursorPosition` says where the session left the cursor.

Speed and personality are fixed when a session is created, so changing them means creating another `Human` on the same page. Pass the old one's position on, and the cursor carries on from where it is instead of jumping to the corner first:

```ts
const quick = await createHuman(page, {
  personality: 'fast',
  initialMousePosition: slow.cursorPosition,
});
```
