---
"@humanjs/mcp": minor
---

The tools now cover the whole `Human` API, and say what each of them can do.

- **New tools:** `human_page_info` (URL and title), `human_reload`, `human_goBack`, `human_goForward`, `human_waitForURL` and `human_waitForLoadState`. They answer with the address the page ended up at, and say so when there was nowhere to go.
- `human_scroll` takes `block`, and `human_create_session` takes `seed` for repeatable motion.
- **Annotations on every tool** (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), so a client can confirm the calls that act and let through the ones that only look. `human_screenshot` is not read-only, because it can write a file.
- **A new tab is reported.** When a click or a key press opens one, the result says so, with its address. The session stays on the original tab.
- `human_selectText` says so when the text you asked for is not in the element and it selected all of it instead.
