---
"@humanjs/cli": patch
---

Every flag does the same in every command, recording or not.

- `--speed`, `--timeout` and the media flags apply with and without `--record`. (`compare` is the exception for `--speed`: each of its lanes has its own.)
- `--viewport` with several sizes keeps the output of all of them. `check` writes a folder per size (`humanjs-check/390x844/dark.png`), and `compare` puts the size in its default name (`humanjs-compare-390x844.mp4`). A single size changes no name.
- `example.com` and `localhost:3000` work wherever a URL does.
- A command that was typed wrong exits with code 2, before a browser opens: a value on an on/off flag (`--headless=false`), a file type `compare` cannot write, something that is not a URL. Code 1 means that it ran and failed.
- A missing ffmpeg is reported in one line before the browser opens, not after the run.
- `run` takes a loose `.ts` script, in a folder with no `package.json`.
