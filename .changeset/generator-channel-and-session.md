---
"@humanjs/generator": minor
---

The recording session is yours alone, and it survives a closed window and a failed export.

- **The dashboard opens with the link the CLI prints**, which carries a token made for that run. The connection that delivers your recording is refused without it, and to any page other than the dashboard itself. If you open the dashboard by typing its address, copy the whole link instead.
- **Closing the recording window no longer ends the session.** The dashboard stays up, and you can edit, run and export what you recorded. The terminal says so. Press Ctrl+C to end the session, which used to happen by itself when the browser closed.
- **An export that cannot be written says why**, in the dashboard and in the terminal. It used to end the process and take the recording with it.
- **Editing during a run is safe.** A replay and a video export work on the steps as they were when you started them. The dashboard offers the next one when the last is over, and says when it is busy with a video.
- A recording holds up to 2,000 steps, and 10 million characters in all. The terminal and the dashboard say when it is full.
