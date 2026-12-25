import { type Browser, type BrowserContextOptions, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await browser?.close();
});

/** Opens the landing page and collects what it reports as an error. */
async function open(options: BrowserContextOptions): Promise<{ page: Page; errors: string[] }> {
  const context = await browser.newContext(options);
  // Served by Vercel in production, and by nothing here.
  await context.route('**/_vercel/**', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: '' }),
  );
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto(inject('siteUrl'), { waitUntil: 'networkidle' });
  return { page, errors };
}

/** The headings and paragraphs a reader would find blank, by their text. */
function hiddenText(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('header a, main h1 span, main h2, main p')]
      .filter((element) => !element.closest('[aria-hidden="true"]'))
      .filter((element) => {
        for (let node: Element | null = element; node; node = node.parentElement) {
          if (getComputedStyle(node).opacity === '0') return true;
        }
        return false;
      })
      .map((element) => element.textContent ?? ''),
  );
}

/** Collects what the page asks for of the video, from here on. */
function videoRequests(page: Page): string[] {
  const urls: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('.mp4')) urls.push(request.url());
  });
  return urls;
}

describe('the landing page', () => {
  it('loads without errors', async () => {
    const { page, errors } = await open({ reducedMotion: 'no-preference' });
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it('hydrates without errors under reduced motion', async () => {
    const { page, errors } = await open({ reducedMotion: 'reduce' });
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it('shows all of its text at once under reduced motion', async () => {
    const { page } = await open({ reducedMotion: 'reduce' });
    expect(await hiddenText(page)).toEqual([]);
    // Still, not merely fast: a delayed entrance hides the headline after the
    // first paint has shown it.
    const animated = await page.evaluate(
      () =>
        [...document.querySelectorAll('header, h1 span')].filter(
          (element) => getComputedStyle(element).animationName !== 'none',
        ).length,
    );
    expect(animated).toBe(0);
    await page.context().close();
  });

  it('shows the demos finished under reduced motion', async () => {
    const { page } = await open({ reducedMotion: 'reduce' });
    // Both sides of the comparison, and the typing and reading demos.
    await expect.poll(() => page.getByText('✓ done', { exact: true }).count()).toBe(4);
    await page.context().close();
  });

  it('shows all of its text without JavaScript', async () => {
    const { page } = await open({ javaScriptEnabled: false });
    // Polled: the entrance above the fold is CSS, and plays here too.
    await expect.poll(() => hiddenText(page), { timeout: 5_000 }).toEqual([]);
    await page.context().close();
  });

  it('plays the side-by-side video once it is on screen, and loads none of it before', async () => {
    const { page } = await open({ reducedMotion: 'no-preference' });
    const requests = videoRequests(page);
    const video = page.getByLabel(/^The same script/);
    expect(await video.getAttribute('preload')).toBe('none');
    expect(requests).toEqual([]);
    await video.scrollIntoViewIfNeeded();
    await expect.poll(() => requests.length).toBeGreaterThan(0);
    await page.context().close();
  });

  it('leaves the side-by-side video to the visitor under reduced motion', async () => {
    const { page } = await open({ reducedMotion: 'reduce' });
    const requests = videoRequests(page);
    const video = page.getByLabel(/^The same script/);
    await video.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    expect(requests).toEqual([]);
    expect(await video.getAttribute('controls')).not.toBeNull();
    await page.context().close();
  });
});
