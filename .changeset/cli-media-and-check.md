---
"@humanjs/cli": minor
---

Add media emulation flags to every command, and a `check` command that reports which ones a page responds to.

`--reduced-motion`, `--color-scheme <light|dark>` and `--forced-colors` are applied before the first navigation, so a page that reads the preference once at boot still sees it. Reduced motion is the one that matters: it cannot normally be exercised without changing an OS setting, so that branch ships unverified — and it fails quietly, since the people who depend on it are the least likely to report it. Paired with `--record`, the path can finally be watched:

```bash
humanjs demo https://your-app.com --reduced-motion --record motion.mp4
```

`humanjs check <url>` renders the page under dark, forced-colors and reduced-motion, writes a full-page screenshot of each, and compares them with a baseline: light, with no accessibility preference, whatever the machine is set to. Four screenshots alone are four screenshots someone has to eyeball; the comparison is the value — a condition that renders the same as the baseline is a page that very likely has no branch for it.

Pages that move on their own can be checked too. Time is held still for every screenshot (CSS animations finished, timers and `requestAnimationFrame` on a paused clock, caret hidden), and each condition is a first visit. What still changes from one load to the next, such as a video, is found by loading the baseline again and left out: the report says how much of the page that is, and calls a condition identical only when all of the page was compared.

Reduced motion is excluded from that verdict on purpose. The difference there is in movement, not layout, so a still frame cannot settle it either way; the command says so and points at the recording route instead of implying a conclusion it cannot support.

When the site answers with an error page, the report says so and the command exits 1.
