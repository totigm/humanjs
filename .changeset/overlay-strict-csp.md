---
"@humanjs/playwright": patch
---

The cursor overlay works on pages with a strict content security policy.

On a page that requires Trusted Types there was no cursor, and an error in the page. On one that forbids inline styles the click ripple did not play and was off to the side of the click, and the console got three errors for each page load. The overlay is now drawn without markup strings, `style` attributes or `<style>` elements, so there is nothing for a policy to refuse.
