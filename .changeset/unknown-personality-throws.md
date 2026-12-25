---
"@humanjs/core": minor
"@humanjs/playwright": minor
---

A personality name that does not exist is an error, with the valid names in it.

`resolvePersonality('carefull')` returned `undefined`, and so did `{ extends: 'carefull' }`. TypeScript catches the typo in a literal, but not a name that arrives through a cast, a config file or plain JavaScript, and the session then failed on its first humanized action with a message about something else. It now throws where the name is resolved, which includes `createHuman()` and `blend()`.

`isPresetName(name)` is new, to check a name before using it.
