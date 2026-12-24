import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { readViewport } from './viewport';

const NAVIGATED = new Error(
  'page.evaluate: Execution context was destroyed, most likely because of a navigation',
);
const SIZE = { width: 900, height: 500 };

function pageWith(given: typeof SIZE | null, evaluate = vi.fn(async () => SIZE)) {
  return { page: { viewportSize: () => given, evaluate } as unknown as Page, evaluate };
}

describe('readViewport', () => {
  it('does not ask a page that was given a size', async () => {
    const { page, evaluate } = pageWith({ width: 1280, height: 720 });

    expect(await readViewport({ page })).toEqual({ width: 1280, height: 720 });
    expect(evaluate).not.toHaveBeenCalled();
  });

  it('asks the next document when one goes away', async () => {
    const { page, evaluate } = pageWith(null);
    evaluate.mockRejectedValueOnce(NAVIGATED).mockRejectedValueOnce(NAVIGATED);

    expect(await readViewport({ page })).toEqual(SIZE);
  });

  it('gives up on a page that never stops navigating', async () => {
    const { page, evaluate } = pageWith(null);
    evaluate.mockRejectedValue(NAVIGATED);

    await expect(readViewport({ page })).rejects.toThrow('because of a navigation');
  });

  it('does not ask a closed page again', async () => {
    const { page, evaluate } = pageWith(null);
    evaluate.mockRejectedValue(new Error('Target page, context or browser has been closed'));

    await expect(readViewport({ page })).rejects.toThrow('has been closed');
    expect(evaluate).toHaveBeenCalledTimes(1);
  });
});
