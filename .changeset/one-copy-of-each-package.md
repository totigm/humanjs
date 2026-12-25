---
"@humanjs/playwright": patch
"@humanjs/recorder": patch
---

`@humanjs/playwright` and `@humanjs/recorder` accept any compatible patch of the `@humanjs` package they depend on, where they used to ask for one exact version. Upgrading one of them no longer leaves two copies of the other in your project.

`@humanjs/recorder` now states the Playwright version it needs: 1.49 or newer. It said 1.40, but `@humanjs/playwright`, which it is built on, has required 1.49 for some time.
