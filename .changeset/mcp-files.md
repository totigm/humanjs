---
"@humanjs/mcp": minor
---

The agent can reach only the files you set aside for it. Some setups need a change:

- **`human_upload` needs `HUMANJS_UPLOAD_DIR`.** It used to default to the server's working directory, which is usually your home or project folder. Set it to a folder that holds only files meant for uploading; without it, the tool explains how. It takes regular files inside that folder, after following symlinks.
- **Existing files are not replaced** by `human_screenshot` and `human_stop_recording` unless the call passes `overwrite: true`. Then the old file stays until the new one is complete.
- **Names are plain and visible**: no path components, nothing starting with a dot. A screenshot's name must end in `.png`, `.jpg` or `.jpeg`, and the image is saved in that format.
- **`human_goto` opens `http`, `https` and `about:blank`.** For local HTML files, set `HUMANJS_ALLOW_FILE_URLS=true` or serve them over http.
- **`human_enable_persistence` takes a profile name** (`profile: "work"`), not a folder. Profiles live under `~/.humanjs`. To use a specific folder, set `HUMANJS_USER_DATA_DIR`.
