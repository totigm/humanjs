import type { Locator } from 'playwright';
import { mayBeSecret } from '../internal/secret-field';

/**
 * What a field holds at this moment, or undefined when that is not known or not
 * ours to write down: it may be one for secrets by now, it has no value
 * (contenteditable), or entering the text took it off the page.
 */
export async function readFieldValue(field: Locator): Promise<string | undefined> {
  try {
    // `count()` answers at once. Asking a field that is gone would wait for it
    // to come back, and hold up the session being recorded.
    if ((await field.count()) !== 1 || (await mayBeSecret(field))) return undefined;
    return await field.inputValue({ timeout: 1000 });
  } catch {
    return undefined;
  }
}
