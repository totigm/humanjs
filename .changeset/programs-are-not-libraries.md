---
"@humanjs/mcp": minor
"@humanjs/skill": minor
"@humanjs/generator": minor
---

These packages are programs, and no longer offer an entry point to import.

`import '@humanjs/mcp'` had nothing to give and started the server; the generator and the skill installer ran too. Run them as before: `npx @humanjs/mcp`, `npx @humanjs/generator <url>`, `npx @humanjs/skill`.

They are also smaller. The CommonJS copy of each is gone, and `@humanjs/mcp` no longer installs `@humanjs/recorder`, which it did not use.
