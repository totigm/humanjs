---
"@humanjs/cli": minor
---

`--viewport` accepts a list.

Passing `--viewport 1440x900,390x844` runs the command once per size, so checking a desktop and a phone layout is one invocation rather than two that have to be kept in sync by hand. It applies to every command, `replay` included, which makes a responsive regression check a single line in CI.

Everything a command writes carries its size: `tour-390x844.gif`, `flow-390x844.spec.ts`, `humanjs-compare-390x844.mp4`, and for `check` a folder per size (`humanjs-check/390x844/dark.png`). A single viewport writes the exact filename requested, with no suffix and no banner.
