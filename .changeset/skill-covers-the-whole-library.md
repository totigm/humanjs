---
"@humanjs/skill": minor
---

The skill covers what the library does now, so an agent does not have to guess it.

- **Fields:** `type` and `paste` add to what is there, and `clear` goes first to replace it. How to fill in date, time, month, week and color fields, and what a line break and a tab do.
- **Failures:** a covered, disabled, missing or ambiguous target fails with the cause in the message, and what to do about each instead of clicking on coordinates. Actions scroll to their target by themselves.
- **Touch** contexts, and the options of `scroll` and `read`.
- **Recordings:** where ffmpeg comes from, `rec.save()`, starting on a page with `{ url }`, and one recording per session.
- **Replays:** skipped steps, timelines from a file, and the size of the page.
- **Secrets:** which fields are masked, and how a step takes its text from an environment variable. It used to suggest editing the exported file.
- **The command line:** `demo`, `run`, `replay` and `check`.

The examples that created a session without `await` are fixed.

**Run the installer again to get it:** `npx @humanjs/skill`, with the same flags as the first time.
