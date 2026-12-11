---
'@humanjs/mcp': minor
---

`HUMANJS_BROWSER` picks the engine: `chromium` (default), `firefox` (Playwright's Firefox build), or `camoufox` (Camoufox's Firefox build, an optional dependency fetched on first launch). `human_browser_info` reports the active engine, and the Chromium-only options (`HUMANJS_CHANNEL`, `HUMANJS_CDP_URL`) are rejected early when a Firefox-based engine is selected.
