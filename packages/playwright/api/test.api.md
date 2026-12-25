# @humanjs/playwright/test

Generated from the built declarations by `pnpm api:update`. Do not edit.

## Exports

- `HumanFixtures`
- `HumanOptions`
- `expect from '@playwright/test'`
- `test`

## Declarations

Includes types that are not exported themselves and that an export mentions.

```ts
import '@humanjs/core';
import 'playwright';
import * as playwright_test from 'playwright/test';
import { CreateHumanOptions, Human } from './index.js';

interface HumanFixtures {
    human: Human;
}

interface HumanOptions {
    humanOptions: CreateHumanOptions;
}

declare const test: playwright_test.TestType<playwright_test.PlaywrightTestArgs & playwright_test.PlaywrightTestOptions & HumanFixtures & HumanOptions, playwright_test.PlaywrightWorkerArgs & playwright_test.PlaywrightWorkerOptions>;
```
