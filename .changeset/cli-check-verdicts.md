---
"@humanjs/cli": patch
---

`humanjs check` verdicts now mean something on animated pages and on a dark-mode machine.

Two things made them wrong:

- **Animation.** Verdicts compared a byte hash of each screenshot, so anything moving on the page — a carousel, an animated demo, a ticking counter — made every condition "render differently from baseline". On the HumanJS landing, all of them did. Screenshots are now taken with time held still (CSS animations finished, timers and `requestAnimationFrame` on a paused clock, caret hidden). What still moves is measured by loading the baseline twice, and a condition has to differ by clearly more than that. When a page does move on its own, the report says by how much.
- **The machine's own appearance.** The baseline was "no emulation", and a headed Chromium follows the operating system — on a Mac in dark mode the baseline was already dark, so `dark` read as "identical — the page may have no branch for it" on every site. The baseline is now pinned to light with no accessibility preference.

With light pinned as the baseline, the separate `light` condition was the baseline compared with itself, so it is gone: `check` now writes `baseline`, `dark`, `forced-colors` and `reduced-motion`, as the README already showed.
