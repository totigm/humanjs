import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { pageSize } from './page-size';

const page = (given: object | null, evaluate = vi.fn()) =>
  ({ viewportSize: () => given, evaluate }) as unknown as Page;

describe('pageSize', () => {
  const size = { width: 800, height: 600 };

  it('is the one the page was given', async () => {
    expect(await pageSize(page(size))).toEqual(size);
  });

  it('is that of the window when the page has none of its own', async () => {
    expect(await pageSize(page(null, vi.fn().mockResolvedValue(size)))).toEqual(size);
  });

  it('asks the next page when this one goes away meanwhile', async () => {
    const evaluate = vi
      .fn()
      .mockRejectedValueOnce(new Error('Execution context was destroyed'))
      .mockResolvedValue(size);
    expect(await pageSize(page(null, evaluate))).toEqual(size);
  });

  it('does not ask for ever', async () => {
    const evaluate = vi.fn().mockRejectedValue(new Error('has been closed'));
    await expect(pageSize(page(null, evaluate))).rejects.toThrow('has been closed');
  });
});
