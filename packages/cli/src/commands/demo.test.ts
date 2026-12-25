import type { Human } from '@humanjs/playwright';
import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { tour } from './demo';

/** A page with nothing on it to read or scroll, so that only the hover is left. */
function emptyPage() {
  const locator = {
    isVisible: vi.fn().mockResolvedValue(false),
    boundingBox: vi.fn().mockResolvedValue(null),
    count: vi.fn().mockResolvedValue(0),
  };
  const page = {
    locator: vi.fn(() => locator),
    viewportSize: vi.fn(() => ({ width: 800, height: 600 })),
    isClosed: vi.fn(() => false),
    setDefaultTimeout: vi.fn(),
    on: vi.fn(),
  };
  return page as typeof page & Page;
}

function humanThat(hover: () => Promise<void>) {
  const human = {
    goto: vi.fn().mockResolvedValue(undefined),
    sleep: vi.fn().mockResolvedValue(undefined),
    hover: vi.fn(hover),
  };
  return human as typeof human & Human;
}

describe('tour', () => {
  it('hovers the element it is given, and says so', async () => {
    const human = humanThat(async () => {});
    const result = await tour(human, emptyPage(), 'https://example.com', { hoverTarget: '#cta' });
    expect(human.hover).toHaveBeenCalledWith('#cta');
    expect(result).toEqual({ hoverTarget: '#cta' });
  });

  it('skips a hover that fails, instead of losing the whole run', async () => {
    const human = humanThat(async () => {
      throw new Error('locator.hover: <div id="cookies"> intercepts pointer events');
    });
    const result = await tour(human, emptyPage(), 'https://example.com', { hoverTarget: '#cta' });
    expect(result).toEqual({ hoverTarget: null });
  });

  it('does not let that hover wait for as long as other actions do', async () => {
    const page = emptyPage();
    const human = humanThat(async () => {
      expect(page.setDefaultTimeout).toHaveBeenCalledOnce();
      expect(page.setDefaultTimeout.mock.calls[0]?.[0]).toBeLessThanOrEqual(3000);
    });
    const result = await tour(human, page, 'https://example.com', { hoverTarget: '#cta' });
    expect(result.hoverTarget).toBe('#cta');
  });

  it('hovers nothing when the first lane found nothing', async () => {
    const human = humanThat(async () => {});
    const result = await tour(human, emptyPage(), 'https://example.com', { hoverTarget: null });
    expect(human.hover).not.toHaveBeenCalled();
    expect(result).toEqual({ hoverTarget: null });
  });

  it('does not take a page that was closed for one with nothing on it', async () => {
    const page = emptyPage();
    const human = humanThat(async () => {
      page.isClosed.mockReturnValue(true);
      throw new Error('Target page, context or browser has been closed');
    });
    const toured = tour(human, page, 'https://example.com', { hoverTarget: '#cta' });
    await expect(toured).rejects.toThrow('was closed');
  });
});
