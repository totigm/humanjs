---
"@humanjs/mcp": minor
---

The server keeps going when something around it goes away, and does not lose recordings.

- **Closing the browser window is no longer the end.** The next call starts a new browser and says so in its result; before, every call failed until `human_restart_browser`. A session made with `human_create_session` is not replaced, but the error says what happened and how to open it again.
- **Calls on one session run in the order they were sent.** An agent can send a whole flow in one turn, as the server's instructions ask it to. The first calls share one browser launch. `human_close_session` and `human_restart_browser` do not wait for an action that is stuck.
- **A blended personality lasts.** `human_set_speed` and `human_stop_recording` used to break the session after `human_set_personality({ blend })`.
- **`human_stop_recording` does not lose the take.** Names, existing files and video targets for a recording without video are checked while it is still running. Each file is then written on its own, the result lists what was saved and what failed, and if nothing could be saved the timeline is kept as `.json`.
- **The process ends with its client.** The server exits, and closes its browser, when the client closes stdin or crashes, not only on a signal. A recording that was open is saved, the timeline first and then the video.
- `human_browser_info` describes the browser that is running and stops asking for a restart once a persistence change has been applied.
- Clients now see the real version of the server.
