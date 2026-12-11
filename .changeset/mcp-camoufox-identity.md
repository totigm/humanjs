---
'@humanjs/mcp': patch
---

Keep one Camoufox device across runs of a persistent profile. Camoufox drew a new identity on every launch, so a profile that kept its cookies showed up as a Mac one day and Windows the next, with a different screen and sometimes a different language. Anti-bot checks bind their clearance cookies to the device, so the drift lost challenges the user had already passed. The identity is now drawn once, saved as `humanjs-identity.json` in the profile and reused. Its screen is drawn to fit the largest monitor, because a headed Camoufox shrinks an oversized screen and the screen size seeds the fonts, voices and media devices: a clamped screen made headed and headless runs two different devices. Camoufox also claims the host's OS by default, so canvas and WebGL render as a stock Firefox instead of returning randomized pixels.
