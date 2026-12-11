---
'@humanjs/mcp': minor
---

`HUMANJS_PERSONALITY` also accepts a JSON extension of a preset, e.g. `{"extends":"distracted","typing":{"typoCorrectionProbability":0.5}}`, so you can tune what the four presets don't cover, such as leaving some typos uncorrected. Field names and value types are checked at startup. Changing speed or stopping a recording no longer resets a blended or custom personality back to its preset.
