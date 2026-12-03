---
"@humanjs/generator": patch
---

Raise the `playwright` floor to `^1.65.0` and the `ws` floor to `^8.22.2`, and rebuild the dashboard against `framer-motion` 14.

No behavior change. The dashboard is the one place a `framer-motion` major reaches published code, so drag-to-reorder was re-run end to end in a real browser against the rebuilt bundle: same resulting order, same messages on the wire.
