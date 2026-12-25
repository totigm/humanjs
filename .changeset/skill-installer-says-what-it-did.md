---
"@humanjs/skill": patch
---

The installer refuses an option it does not know, with the list of the ones it takes, before it writes anything. When one of several tools cannot be installed, the others still are: it lists the files it wrote, says which tool failed and why, and exits 1.
