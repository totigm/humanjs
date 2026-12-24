# @humanjs/recorder

Generated from the built declarations by `pnpm api:update`. Do not edit.

## Exports

- `RecordCallback`
- `RecordOptions`
- `Recording from '@humanjs/playwright'`
- `record`

## Declarations

Includes types that are not exported themselves and that an export mentions.

```ts
import { BrowserContextOptions, CreateHumanOptions, Human, InstallMouseHelperOptions, LaunchOptions, MyBrowserName, Page, Recording, RecordingQuality } from '@humanjs/playwright';

type RecordCallback = (human: Human, page: Page) => Promise<void>;

interface RecordOptions extends CreateHumanOptions {
    readonly output?: string;
    readonly name?: string;
    readonly quality?: RecordingQuality;
    readonly captureInputs?: boolean;
    readonly url?: string;
    readonly viewport?: {
        readonly width: number;
        readonly height: number;
    };
    readonly headless?: boolean;
    readonly launch?: LaunchOptions;
    readonly context?: BrowserContextOptions;
    readonly userDataDir?: string;
    readonly cdpUrl?: string;
    readonly myBrowser?: boolean | MyBrowserName;
    readonly channel?: string;
    readonly cursor?: boolean | InstallMouseHelperOptions;
}

declare function record(fn: RecordCallback): Promise<Recording>;

declare function record(options: RecordOptions, fn: RecordCallback): Promise<Recording>;
```
