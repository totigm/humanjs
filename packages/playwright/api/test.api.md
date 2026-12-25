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
import { CreateHumanOptions, Human } from './index.js';
import { expect } from '@playwright/test';

interface HumanFixtures {
    human: Human;
}

interface HumanOptions {
    humanOptions: CreateHumanOptions;
}

declare const test: import('playwright/test').TestType<import('playwright/test').PlaywrightTestArgs & import('playwright/test').PlaywrightTestOptions & HumanFixtures & HumanOptions, import('playwright/test').PlaywrightWorkerArgs & import('playwright/test').PlaywrightWorkerOptions>;
```
