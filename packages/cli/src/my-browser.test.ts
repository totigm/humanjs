import { EventEmitter } from 'node:events';
import type { Browser } from 'playwright';
import { describe, expect, it } from 'vitest';
import { type CliOptions, parseArgs } from './args';
import { SetupError } from './browser';
import { type BorrowedBrowser, inWindow, WindowGoneError } from './my-browser';

/** A browser in which no window opens. It quits a moment after that, or stays. */
function browserWithoutWindows(quits: boolean): BorrowedBrowser {
  let isConnected = true;
  const browser = Object.assign(new EventEmitter(), { isConnected: () => isConnected });
  return {
    name: 'Chromium',
    // Only what is used of it.
    browser: browser as unknown as Browser,
    flowMayClose: false,
    uncaught: new Promise<never>(() => {}),
    hasLeft: () => false,
    async openWindow() {
      if (quits) {
        setTimeout(() => {
          isConnected = false;
          browser.emit('disconnected');
        }, 20);
      }
      throw new Error('No window for you.');
    },
  };
}

describe('inWindow', () => {
  const options: CliOptions = parseArgs(['demo', 'example.com']).options;
  const open = (quits: boolean) =>
    inWindow(browserWithoutWindows(quits), options, async () => 'done');

  it('says that the browser was closed when that is why no window opens', async () => {
    const error = await open(true).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(WindowGoneError);
    expect(error).toHaveProperty(
      'message',
      'Chromium was closed, or ended the connection, before this was done.',
    );
  });

  it('says what the browser says otherwise', async () => {
    await expect(open(false)).rejects.toThrow(new SetupError('No window for you.'));
  });
});
