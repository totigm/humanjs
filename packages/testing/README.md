# @humanjs/testing

What the tests of several packages here share. It is private and never published.

There is nothing to build: tests import the source. Add it to the package that needs it as `"@humanjs/testing": "workspace:*"`, under `devDependencies`, and run `pnpm install`.

## `openPersonsBrowser`

A Chromium that plays the browser somebody already has open: started by hand, with a profile of its own in a temporary home folder, so a test never reaches the real browser of whoever runs it.

```ts
import { openPersonsBrowser } from '@humanjs/testing';
import { chromium } from 'playwright';

const person = await openPersonsBrowser(chromium.executablePath());
const tab = await person.openTab('data:text/html,<title>theirs</title>');

// Connect to `person.cdpUrl`, or give the code under test `person.env` and let it find 'chromium'.

await tab.evaluate('document.title'); // what the person would see, whoever else is connected
const question = await tab.ask('Delete it?'); // confirm() is on the screen now
await question.accept(); // true, or an error if somebody else answered it
await person.tabs(); // the id and url of every tab
await person.closeTab(tab.id); // any tab, also one that is not theirs
await person.quit(); // also deletes the home folder
```

- **To be found as `chromium`**, on macOS and on Linux: give `person.env` to the process you start, or to `vi.stubEnv` one by one. It has `HOME`, `XDG_CONFIG_HOME` and `PLAYWRIGHT_BROWSERS_PATH`, the last one because Playwright would look for its browsers in the new home.
- **It accepts connections without asking for permission**, unlike a browser where the person ticked the checkbox.
- **Its tabs are watched over a connection that leaves them alone.** Playwright answers dialogs and changes how pages look when it connects, which is what these tests are about.
