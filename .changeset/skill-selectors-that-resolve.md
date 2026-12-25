---
"@humanjs/skill": minor
---

The skill now teaches selectors that work.

Its examples used bare names, like `human.click('Buy now')`, described as "resolved by accessible name". Nothing resolves them: strings go to `page.locator()`, which reads that one as CSS and times out. So an agent that followed the skill wrote code that could not run. The examples now use `page.getByRole(…)` and `page.getByLabel(…)`, or `'role=button[name="Buy now"]'` where only a string fits, and the skill says why a bare name fails.

It also covers replaying a recorded timeline, media emulation, the page outline, and the navigation methods.

**Run the installer again to get it:** `npx @humanjs/skill`, with the same flags as the first time.
