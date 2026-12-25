---
"@humanjs/core": patch
"@humanjs/playwright": patch
"@humanjs/recorder": patch
"@humanjs/mcp": patch
"@humanjs/cli": patch
"@humanjs/generator": patch
"@humanjs/skill": patch
---

Built with tsdown instead of tsup, which is no longer maintained. Same files, same exports and same types. `@humanjs/playwright/test` now imports the main entry instead of sharing an internal chunk with it.
