# Use the browser you already have open — design

- **Date:** 2026-12-24
- **Status:** approved on 2026-12-24. Plan: `docs/plans/2026-12-24-use-my-browser.md`
- **Packages:** `@humanjs/playwright` (finds and attaches), `@humanjs/mcp`, `@humanjs/cli`, `@humanjs/recorder` (use it)

## Why

The separate Chromium HumanJS opens gets in the way: it starts without your logins, and at times it does not close.
Working in the browser you already use removes the second browser altogether.

The part about not closing is also a bug (the MCP server outlives its client) and is being fixed on its own, for whoever
keeps using the separate browser.

## What it is like to use

```
$ npx @humanjs/cli demo https://your-app.com --my-browser
Dia is open, but it is not accepting connections yet.
In Dia, open  chrome://inspect/#remote-debugging  and tick the checkbox.
Waiting… Dia is asking for permission: choose Allow.
✓ Connected to Dia
```

The checkbox is a one-time step. The browser asks for permission when something connects; the MCP server therefore connects
once and keeps that connection.

| Where | How |
|---|---|
| CLI, any command but `check` | `--my-browser`, or `--my-browser=dia` |
| MCP | `HUMANJS_MY_BROWSER=true`, or `=dia` |
| Recorder | `record({ myBrowser: true })`, or `'dia'` |
| Library | `const { page, close } = await openInMyBrowser({ browser: 'dia' })` |

Without a name: the one that accepts connections; if none does, the one that is running. If several qualify, it lists them and
asks for a name. An MCP tool returns these instructions as its result, so the agent can pass them on.

## Goals

- Your logins, your extensions, no second browser.
- It never gets in your way: **its own window**, in the same profile. You keep using yours, and your mouse is not moved.
- It leaves nothing behind: at the end it closes its window. It never closes your browser or a tab of yours.
- When something is missing, it says what to do in your browser, by name.

## Not in this version

- **Your open tabs.** It neither reads nor drives them; the visible cursor exists only in its window. Being signed in does not
  need them, since the profile is the same.
- **An extension.** Next step, as an alternative for people who prefer sharing single tabs to opening the whole profile. The
  first candidate is Playwright's own.
- Firefox and Safari: they do not offer this connection.
- Becoming the default. A clean browser stays the default: it is repeatable, and it cannot touch your accounts.

It must never turn into a way to look like someone else, or to get past a site's checks. The point is convenience.

## Approaches considered

1. **The browser's own remote-debugging switch (chosen).** Built into Chrome 144 and later, and into browsers made from it.
   Nothing to install or maintain. In exchange, whoever connects can reach the whole profile.
2. **Playwright's extension.** Shares single tabs. Says "Playwright", and its protocol is internal.
3. **An extension of our own.** The most control, and a store listing to maintain for one person.

The maintainer chose 1 first, and an extension later as an option.

## What was checked

On a Mac, with temporary profiles, on 2026-12-24:

- Chrome 159 with the switch on writes its address to `DevToolsActivePort` in the profile folder. Playwright connects to it.
- A new window in that browser keeps drawing at full rate, and can be recorded, with another window in front.
- `human.click` works there, and the cursor does not appear in other tabs. After leaving, their tabs are as they were.
- Dia ships the same setting. **Not yet confirmed by connecting to it.**

## How it works

- **Finding it.** A table of browsers with their profile folder on macOS, Windows and Linux: Chrome (stable and pre-release),
  Edge, Brave, Arc, Dia, Vivaldi, Opera, Chromium. A `DevToolsActivePort` left behind by a crash is told apart by checking that the
  port answers. The README lists as supported only what has been tried, and the rest as "should work".
- **Waiting.** Up to two minutes for the checkbox and for permission, with one line for each.
- **The window.** Created with `Target.createTarget({ newWindow: true })`. It keeps its natural size: `human_set_viewport` explains that
  it does not apply here. Tabs opened from ours belong to the session; any other is ignored.
- **`HUMANJS_CDP_URL` stays** for browsers started by hand, and behaves the same way: its own window, instead of taking the first tab
  and drawing the cursor on all of them, as it does today.
- **Your tabs stay unseen.** The connection is ours, and Playwright is told only about our window and what is opened from it. This needs
  Playwright 1.61.
- **Consent.** Only the environment or a flag turns it on, never a tool the agent can call. The browser asks on top of that.
- **Docs.** The MCP README says attaching to your everyday Chrome is impossible. That was true until Chrome 144.

## Errors that need a clear message

Not running; older than Chrome 144; switched off by company policy; permission denied; closed halfway through (the MCP server reconnects on
the next call and says so); Firefox or Safari asked for by name.

## Tests

- Finding: made-up profile folders per system, a stale file, two browsers at once.
- Real browser: Chromium with a temporary profile and two tabs open. Own window, other tabs untouched and never given a cursor, a recording with
  another window in front, everything as it was at the end.
- By hand before release: Chrome and Dia, from the checkbox to the end.

## Size

One pull request, on top of the MCP fixes in progress.

## Left to whoever builds it

Names of internal modules, the exact wording of messages, and how the instructions are refreshed while waiting.
