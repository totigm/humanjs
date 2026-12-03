---
"@humanjs/skill": patch
---

Rebuild the installer against `@clack/prompts` 1.9.

The prompt library is bundled into the published file, so a release is the only way the update reaches `npx @humanjs/skill`. No behavior change: both the interactive picker and the flag-driven install were run against the rebuilt bundle.
