# Use my browser: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let HumanJS work in a window of the browser the person already has open, with their logins, from the CLI, the MCP server, the recorder and the library.

**Architecture:** `@humanjs/playwright` gets one module, `my-browser`, that finds a running browser, waits until it accepts connections, connects, and opens a window of its own. The other three packages only call it. `cdpUrl` / `HUMANJS_CDP_URL` go through the same module.

**Tech Stack:** TypeScript, Playwright (`chromium.connectOverCDP`), Chrome DevTools Protocol, vitest.

**Spec:** `docs/specs/2026-12-24-use-my-browser-design.md`

**Base:** `docs/skill` (#197), which is on top of `release/all-open` (#196).

## Global constraints

- Chrome 144 or later, and browsers made from it. Never Firefox or Safari.
- Playwright 1.61 or later for this feature: `connectOverCDP(transport)` appeared there. The peer range of the packages stays `>=1.49.0`.
- **Playwright never learns about the person's tabs.** The connection is ours: it hands over our own window and what is opened from it, and keeps the rest to itself.
- **Tests and trials never touch the real browser of whoever runs them.** Every test uses a temporary home folder (`Machine.home`,
  or `HOME` for a spawned process, with `PLAYWRIGHT_BROWSERS_PATH` set to where the browsers really are) or a `cdpUrl` of a Chromium it started.
- The module that connects loads Playwright, and `ws`, only when somebody connects.
- A window of ours is closed with its own `close()`, or with `disconnect()`. `context.close()` and `browser.close()` end the connection and leave the window behind.
- A process that is connected must not block its event loop: the person's links that open in a new tab wait meanwhile.
- The person is asked for permission once per command or server, not once per window.
- Off by default. Only a flag, an environment variable or an option in code turns it on; never a tool the agent can call.
- It never closes the browser or a tab of the person's, never moves the system's mouse, and shows the cursor only in its own window.
- Never framed as a way to look like someone else or to get past a site's checks.
- `CLAUDE.md` applies: named exports, strict types, no "undetectable" claims, no `Co-Authored-By`, no "Generated with" footer.

## What was measured for this plan

Throwaway profiles, Playwright 1.65.2 and 1.49.0, Chrome for Testing 159:

- Connecting with Playwright's defaults **answers `confirm()` in the person's own tabs** and turns their dark-mode tabs light. A `dialog` listener on the context prevents the first; `noDefaults` prevents the second. Playwright 1.49 accepts `noDefaults` and ignores it.
- `page.clock` works on the whole context, so it would stop the clock in the person's tabs.
- Connecting waits for every tab, so one that shows a dialog holds it up until the timeout, and all that time Playwright answers the dialogs of the others.
- With a transport that hides the person's tabs (Playwright 1.65.2): connecting takes 26 ms with a stuck tab, their dialogs, dark mode and clock are left
  alone, and links with `target="_blank"`, popups and a popup whose opener closed are still seen as ours.
- `Target.createTarget({ newWindow: true })` opens in the profile that was used last, and Playwright sees the page.
- On macOS a running browser has a `SingletonLock` link in its profile folder that ends in its process id. Chrome and Dia both write their Chromium version to `Last Version`.

## Review focus

1. A `confirm()` or `alert()` in one of the person's own tabs while HumanJS is connected: it stays open for them to answer (Task 2).
2. The person drags a tab of theirs into our window: it survives when we finish (Task 2).
3. The person closes our window halfway: the action fails saying so, and the next one opens a new window without asking for permission again (Task 3).
4. Dark mode, downloads and the clock in their tabs do not change; an older Playwright is refused instead of changing them (Tasks 2 and 4).
5. Several browsers, or several profiles, are open: it asks for a name for the first, uses the last-used one for the second (Tasks 1 and 2).

## Files

| File | Responsibility |
|---|---|
| `packages/playwright/src/my-browser/browsers.ts` | The table of browsers: id, name, profile folder per system |
| `packages/playwright/src/my-browser/find.ts` | Which are open, which accept connections, which one to use |
| `packages/playwright/src/my-browser/index.ts` | Wait, connect, open a window, let go |
| `packages/mcp/src/env.ts`, `browser-source.ts`, `tools/browser.ts`, `tools/config.ts` | The `mine` mode |
| `packages/cli/src/args.ts`, `session.ts`, `index.ts` | `--my-browser` |
| `packages/recorder/src/record/index.ts` | `myBrowser` |

---

### Task 1: Find the browser

**Files:** create `browsers.ts`, `find.ts`, `find.test.ts` in `packages/playwright/src/my-browser/`.

**Produces:**

```ts
export type MyBrowserName =
  | 'chrome' | 'chrome-beta' | 'chrome-dev' | 'chrome-canary' | 'edge' | 'brave'
  | 'arc' | 'dia' | 'vivaldi' | 'opera' | 'chromium';
export interface Machine {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly env: NodeJS.ProcessEnv;
}
export interface FoundBrowser {
  readonly id: MyBrowserName;
  readonly name: string;            // 'Google Chrome', 'Dia'
  readonly majorVersion: number | null;
  readonly endpoint: string | null; // ws:// address when it accepts connections
}
export function parseMyBrowserName(value: string): MyBrowserName; // throws
export function findOpenBrowsers(machine?: Machine): Promise<FoundBrowser[]>;
export function chooseBrowser(open: readonly FoundBrowser[], name?: MyBrowserName): FoundBrowser; // throws
```

Profile folders. macOS is under `~/Library/Application Support`, Windows under `%LOCALAPPDATA%` (Opera: `%APPDATA%`), Linux under `$XDG_CONFIG_HOME`, or `~/.config` without it. A dash means the browser is not offered there.

| id | macOS | Windows | Linux |
|---|---|---|---|
| chrome | `Google/Chrome` | `Google/Chrome/User Data` | `google-chrome` |
| chrome-beta | `Google/Chrome Beta` | `Google/Chrome Beta/User Data` | `google-chrome-beta` |
| chrome-dev | `Google/Chrome Dev` | `Google/Chrome Dev/User Data` | `google-chrome-unstable` |
| chrome-canary | `Google/Chrome Canary` | `Google/Chrome SxS/User Data` | — |
| edge | `Microsoft Edge` | `Microsoft/Edge/User Data` | `microsoft-edge` |
| brave | `BraveSoftware/Brave-Browser` | `BraveSoftware/Brave-Browser/User Data` | `BraveSoftware/Brave-Browser` |
| arc | `Arc/User Data` | — | — |
| dia | `Dia/User Data` | — | — |
| vivaldi | `Vivaldi` | `Vivaldi/User Data` | `vivaldi` |
| opera | `com.operasoftware.Opera` | `Opera Software/Opera Stable` | `opera` |
| chromium | `Chromium` | `Chromium/User Data` | `chromium` |

- [ ] **Step 1: Write the failing tests** with made-up profile folders in a temporary directory. `endpoint` is checked against a real `net` server on a free port.

```ts
// a folder per system is found: one case each for darwin, win32, linux
expect((await findOpenBrowsers(machine)).map((b) => b.id)).toEqual(['chrome']);
// SingletonLock naming a process that is gone, and a folder with no lock: not open
expect(await findOpenBrowsers(machine)).toEqual([]);
// DevToolsActivePort "9333\n/devtools/browser/abc" with that port listening / with nothing listening
expect(found.endpoint).toBe('ws://127.0.0.1:9333/devtools/browser/abc');
expect(stale.endpoint).toBeNull();
// "Last Version" 159.0.8154.113 / missing
expect(found.majorVersion).toBe(159);
expect(unknown.majorVersion).toBeNull();
// choosing
expect(chooseBrowser([chrome, diaAccepting]).id).toBe('dia');
expect(chooseBrowser([chrome]).id).toBe('chrome');
expect(chooseBrowser([chrome, dia], 'chrome').id).toBe('chrome');
expect(() => chooseBrowser([chrome, dia])).toThrow('Google Chrome and Dia are open. Say which one to use: chrome or dia.');
expect(() => chooseBrowser([])).toThrow('No browser that HumanJS can use is open.');
expect(() => chooseBrowser([chrome], 'dia')).toThrow('Dia is not open. Open it and try again.');
expect(() => chooseBrowser([{ ...chrome, majorVersion: 143 }])).toThrow('Google Chrome is version 143. This needs 144 or later: update it and try again.');
expect(() => parseMyBrowserName('firefox')).toThrow('Firefox does not offer this connection.');
expect(() => parseMyBrowserName('safari')).toThrow('Safari does not offer this connection.');
expect(() => parseMyBrowserName('chrom')).toThrow('"chrom" is not a browser HumanJS knows. Use one of: chrome,');
```

- [ ] **Step 2: Run them.** `pnpm --filter @humanjs/playwright exec vitest run src/my-browser` → FAIL, module not found.
- [ ] **Step 3: Implement.** Open means: on macOS and Linux, `SingletonLock` is a link ending in `-<pid>` and that process exists; on Windows, a file called `lockfile` exists in the folder. The port answers when a TCP connection to `127.0.0.1` succeeds within 500 ms.
- [ ] **Step 4: Run them.** Same command → PASS.
- [ ] **Step 5: Commit.** `feat(playwright): find the browser that is already open`

### Task 2: Connect and open a window

**Files:** create `packages/playwright/src/my-browser/index.ts`, `my-browser.test.ts`, `my-browser.integration.test.ts`; modify `packages/playwright/src/index.ts` (exports), `packages/playwright/README.md`.

**Consumes:** everything Task 1 produces.

**Produces:**

```ts
export interface MyBrowserOptions {
  readonly browser?: MyBrowserName;
  /** A browser started by hand. Skips looking for one. */
  readonly cdpUrl?: string;
  /** For the checkbox and for permission, each. Default 120_000. */
  readonly timeoutMs?: number;
  /** One line per thing the person has to do. */
  readonly onWaiting?: (instruction: string) => void;
  readonly cursor?: boolean | InstallMouseHelperOptions; // default true
}
export interface MyBrowserWindow {
  readonly page: Page;
  close(): Promise<void>; // our pages only; calling it twice is fine
}
export interface MyBrowser {
  readonly name: string;
  readonly browser: Browser;
  openWindow(): Promise<MyBrowserWindow>;
  disconnect(): Promise<void>; // closes our windows, then the connection
}
export function connectToMyBrowser(options?: MyBrowserOptions): Promise<MyBrowser>;
/** Both steps in one; `close` also disconnects. */
export function openInMyBrowser(options?: MyBrowserOptions): Promise<MyBrowserWindow & { readonly name: string }>;
```

Public: these, `MyBrowserName` and `parseMyBrowserName`. The rest of Task 1 stays internal.

- [ ] **Step 1: Write the failing unit tests** (a stubbed finder and `connectOverCDP`):

```ts
// no endpoint at first, then one: one instruction, then it connects
expect(lines[0]).toBe('Dia is open, but it is not accepting connections yet.\nIn Dia, open  chrome://inspect/#remote-debugging  and tick the checkbox.');
expect(lines[1]).toBe('Dia is asking for permission: choose Allow.');
// the checkbox never comes
await expect(connecting).rejects.toThrow('Dia did not start accepting connections. If the checkbox is greyed out, whoever manages this computer has switched it off.');
// connectOverCDP fails while the port still answers
await expect(connecting).rejects.toThrow('Dia did not let HumanJS connect. Try again and choose Allow.');
// Playwright 1.59 (1.60 is refused too)
await expect(connecting).rejects.toThrow('Using your own browser needs Playwright 1.61 or later; this project has 1.59.0.');
// a cdpUrl with a token in it that cannot be reached
expect(error.message).toContain('localhost:9222');
expect(error.message).not.toContain('token');
```

- [ ] **Step 2: Write the failing browser tests** against a Chromium started with `--remote-debugging-port=0` and a temporary profile, with two tabs of "the person's", observed through a CDP connection of the test's own. (`borrowedBrowser` in `packages/recorder/src/record/lifecycle.integration.test.ts` shows how to start it.)

```ts
it('opens a window of its own and leaves nothing behind');        // other windowId; same tabs and urls before and after; browser alive
it('leaves a dialog in another tab for the person');               // confirm() there is pending after 1 s; answered by the test → true
it('dismisses a dialog in its own window, unless somebody listens');
it('leaves dark mode and the clock of other tabs alone');          // --force-dark-mode; matchMedia true during; Date.now() advances
it('shows the cursor in its window and in no other tab');                   // count of [data-humanjs-cursor]: 1 and 0
it('closes the tabs its page opened, and not one that was moved in'); // window.open from ours closes; a person's tab in our windowId stays
it('can open a second window over the same connection');
```

- [ ] **Step 3: Run both** → FAIL, module not found.
- [ ] **Step 4: Implement.** Decisions the tests do not show:
  - Poll `findOpenBrowsers` every 500 ms while waiting for the checkbox.
  - The unit tests pass on Playwright 1.49, and the browser tests of this module are skipped below 1.61, except the one for the refusal: the
    compatibility workflow runs both on 1.49. `noDefaults` is not in the types of 1.49 either, and the package is type-checked against them.
  - Reading the version has to work from the ESM and the CJS build (`pnpm check:packed` or a script against `dist/` proves it).
  - Of a tab that is not ours, nothing but its id and its opener is looked at, and nothing is kept.
  - `connectOverCDP(transport, { noDefaults: true })`, with a WebSocket of our own. An open socket means the person allowed it; one that closes before means
    they did not, or that the browser quit. The permission line is sent if that takes longer than 1 s. The version comes from `playwright/package.json`.
  - The transport drops `Target.attachedToTarget` for every target that is not ours, resumes it if it waits for a debugger, and detaches from it. So Playwright
    does not wait for a tab that is stuck, does not answer its dialogs, and nothing that works on a whole context reaches it.
  - Ours are the target that `Target.createTarget({ url: 'about:blank', newWindow: true })` returns and, recursively, every one whose `openerId` is ours.
    Attached targets are held back while that call is on its way, because they arrive before its answer.
  - With `noDefaults`, focus emulation is off, and a covered window stops drawing: send `Emulation.setFocusEmulationEnabled` on the session of each target of ours.
  - Dialogs of our pages are Playwright's to dismiss when nobody listens, as usual. No listener of ours is needed.
  - `close()` closes our pages one by one, never by window id.
- [ ] **Step 5: Run both three times** → PASS each time.
- [ ] **Step 6: Document** in the package README, under "Use the browser you already have open": the one-time checkbox, what it can reach (the whole profile), the profile used last, the versions. Supported: only what Task 6 tries. The rest: "should work".
- [ ] **Step 7: Commit** with a minor changeset. `feat(playwright): work in a window of the browser that is already open`

### Task 3: MCP server

**Files:** modify `packages/mcp/src/{env,browser-source,session-manager,server}.ts`, `tools/{browser,config}.ts`, their tests, `README.md`.

**Consumes:** `connectToMyBrowser`, `MyBrowser`, `MyBrowserWindow`, `parseMyBrowserName`.

**Produces:** `BrowserConfig` gains `{ mode: 'mine'; browser?: MyBrowserName }`. `HUMANJS_MY_BROWSER` takes `true`, `false` or a name. Order: `HUMANJS_CDP_URL`, `HUMANJS_MY_BROWSER`, persistent, ephemeral.

- [ ] **Step 1: Write the failing tests.**

```ts
expect(readEnv().browser).toEqual({ mode: 'mine', browser: 'dia' }); // =dia ; `true` → { mode: 'mine' }
// the first call, while the checkbox is missing: an error with the instructions, after 20 s at most
expect(first).toMatchObject({ isError: true });
expect(first.text).toContain('chrome://inspect/#remote-debugging');
// the connection attempt goes on behind it, so the next call works, over the same single connection
expect(next.isError).toBe(false);
expect(connects).toBe(1);
// close_session closes our window and keeps the connection; restart and shutdown disconnect
// the person closes our window: that call fails, the next opens another and says the session was restarted; connects is still 1
// the browser quits: the next call connects again and says so
// human_set_viewport in `mine` and `cdp`
expect(text).toContain('This is a window of your own browser, so it keeps its size.');
// human_browser_info
expect(text).toContain('Mode: a window in your own browser (Dia), with your logins.');
```

- [ ] **Step 2: Run them** → FAIL.
- [ ] **Step 3: Implement.** `mine` and `cdp` share one code path in `BrowserSource`: `#launch` calls `connectToMyBrowser`, `open` calls `openWindow`, `release` calls the window's `close`. Waiting is bounded in `#ensure` at 20 s, below the timeout of common MCP clients, with the attempt left running for its two minutes. Both keep the single-session rule.
  When a call gives up waiting, `abandon()` must not end that attempt. Nothing the server reports (console, network, tabs) may come from a page that is not ours.
- [ ] **Step 4: Run the unit and browser suites of the package** → PASS.
  A window of the person's browser keeps its size, so a session that is reopened must not carry one over (`session-manager.ts` turns a missing size into the default one).
  The lines of `onWaiting` go into the result of the call that gives up waiting. Nothing goes to stdout: that is where the protocol is.
- [ ] **Step 5: Rewrite "Attaching over CDP"** in the README around `HUMANJS_MY_BROWSER`, and remove the claim that attaching to an everyday Chrome is impossible. The privacy section says the agent acts with the person's accounts. Tell the agent in the server instructions to pass the steps on to the person.
- [ ] **Step 6: Commit** with a minor changeset that also says that `HUMANJS_CDP_URL` now works in its own window instead of the first tab. `feat(mcp): work in the user's own browser`

### Task 4: CLI

**Files:** modify `packages/cli/src/{args,session,index}.ts`, `commands/check.ts`, their tests, `README.md`.

**Consumes:** `connectToMyBrowser`, `openInMyBrowser`, `parseMyBrowserName`.

**Produces:** `CliOptions.myBrowser?: true | MyBrowserName`.

- [ ] **Step 1: Write the failing tests.**

```ts
expect(parse('demo', url, '--my-browser').options.myBrowser).toBe(true);
expect(parse('demo', url, '--my-browser=dia').options.myBrowser).toBe('dia');
expect(() => parse('demo', url, '--my-browser', '--headless')).toThrow('--my-browser uses a window you can see, so it does not go with --headless.');
expect(() => parse('demo', url, '--my-browser', '--viewport', '390x844')).toThrow('--my-browser uses a real window, which keeps its size, so it does not go with --viewport.');
expect(() => parse('check', url, '--my-browser')).toThrow('check opens the page in a clean profile for every condition, so it needs a browser of its own and does not go with --my-browser.');
// integration, against a borrowed browser: demo, run, replay and compare finish, record, and leave its tabs as they were
// stderr has the instructions, then '✓ Connected to Chromium'; stdout has only what the command reports
```

- [ ] **Step 2: Run them** → FAIL.
- [ ] **Step 3: Implement** in `withContext` / `withHuman`: with `myBrowser` the page comes from `openInMyBrowser`, `--reduced-motion`, `--color-scheme` and `--forced-colors` are applied with `page.emulateMedia` before the flow, and `--timeout` with `page.setDefaultTimeout`. Chromium is not downloaded.
  `replay` opens its browser by itself and needs the same; a recorded viewport does not apply to a real window. `compare` opens both lanes over one
  connection, so permission is asked for once. Ctrl-C closes the window before leaving: `exit.ts` ends the process at once today, and the window would
  stay, so in this mode the signal waits for the window to close, two seconds at most, and a second Ctrl-C leaves immediately.
- [ ] **Step 4: Run the unit and browser suites of the package** → PASS.
- [ ] **Step 5: Help text and README**: the flag, the example of the spec, and why `check` stays out.
- [ ] **Step 6: Commit** with the package's initial changeset updated. `feat(cli): add --my-browser`

### Task 5: Recorder

**Files:** modify `packages/recorder/src/record/index.ts`, its tests, `README.md`.

**Consumes:** `openInMyBrowser`.

**Produces:** `RecordOptions.myBrowser?: true | MyBrowserName`. Order: `cdpUrl`, `myBrowser`, `userDataDir`, a new browser.

- [ ] **Step 1: Write the failing tests:** `myBrowser: 'dia'` reaches `openInMyBrowser({ browser: 'dia' })`; `cdpUrl` goes through it too; against a borrowed browser, a `.gif` is written, the size is the window's, its tabs are untouched and the process ends.
- [ ] **Step 2: Run them** → FAIL.
- [ ] **Step 3: Implement** in `acquireRecordingContext`, with instructions on stderr. The browser tests for `cdpUrl` change from "the first tab" to "a window of its own".
- [ ] **Step 4: Run the unit and browser suites of the package** → PASS.
  The unit tests pass on Playwright 1.49. The changeset says that `cdpUrl` now opens a window of its own and needs Playwright 1.61.
- [ ] **Step 5: README, minor changeset, commit.** `feat(recorder): record in the browser that is already open`

### Task 6: The whole thing, by hand

- [ ] **Step 1: Refresh** `pnpm api:update`, the skill (`packages/skill/templates/skill-body.md`, one short section), `ROADMAP.md` (the extension as next step) and the public API block in `CLAUDE.md`.
- [ ] **Step 2: Run** `pnpm verify` and `pnpm test:integration` → all pass.
- [ ] **Step 3: Try Chrome and Dia**, together with the maintainer, from the unticked checkbox to the end: `demo --my-browser=chrome --record`, the same in Dia, with another window in front, and one MCP session. Only what worked is listed as supported.
- [ ] **Step 4: Open the pull request**, stacked, listing what was tried by hand and on which versions.

## Where this differs from the spec

`check` does not take `--my-browser`: it loads the page in a clean profile for every condition, and starts the browser in high contrast for one of them. Neither can be done in the browser the person is using.
