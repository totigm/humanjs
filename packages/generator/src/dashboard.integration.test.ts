import { tmpdir } from 'node:os';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { ClientMessage } from './protocol';
import { createDashboardServer, type DashboardServer } from './server';
import { Session } from './session';

/** The built dashboard in a real browser, on a session with no recording window. */
describe('dashboard', () => {
  let browser: Browser;
  let server: DashboardServer;
  let session: Session;
  let page: Page;
  let commands: ClientMessage[];

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => {
    await browser.close();
  });

  beforeEach(async () => {
    commands = [];
    server = await createDashboardServer({ dashboardDir: inject('dashboardDir') });
    server.wss.on('connection', (socket) => {
      socket.on('message', (data) => commands.push(JSON.parse(data.toString()) as ClientMessage));
    });
    session = new Session({
      targetUrl: 'https://app.example',
      server,
      outputDir: tmpdir(),
      replay: () => {},
      cancelReplay: () => {},
      exportVideo: () => {},
    });
    page = await browser.newPage();
  });
  afterEach(async () => {
    await page.close();
    session.close();
    await server.close();
  });

  const click = (target: string) => session.capture({ type: 'click', params: { target } });
  const details = () => page.locator('.step .detail').allTextContents();

  it('shows the session to whoever has the link, and only to them', async () => {
    click('#a');
    await page.goto(server.url);
    await expect.poll(details).toEqual(['#a']);

    await page.goto('about:blank');
    await page.goto(new URL(server.url).origin);
    await page.getByText('the link the generator printed').waitFor();
    expect(await details()).toEqual([]);
  });

  it('sends one reorder per drag, when the row is let go', async () => {
    for (const target of ['#a', '#b', '#c']) click(target);
    await page.goto(server.url);
    await expect.poll(details).toEqual(['#a', '#b', '#c']);

    const grips = page.getByRole('button', { name: 'drag to reorder' });
    const from = await grips.nth(0).boundingBox();
    const to = await grips.nth(2).boundingBox();
    if (!from || !to) throw new Error('no grips');
    const x = from.x + from.width / 2;
    await page.mouse.move(x, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, to.y + to.height, { steps: 25 });
    await expect.poll(details).toEqual(['#b', '#c', '#a']);
    expect(commands).toEqual([]);

    // An action captured mid-drag waits for the row to be let go.
    click('#d');
    await page.mouse.up();
    await expect.poll(details).toEqual(['#b', '#c', '#a', '#d']);
    expect(commands.map((command) => command.type)).toEqual(['reorder']);
  });

  it('says when the recording window closes, and when the session ends', async () => {
    await page.goto(server.url);
    session.recordingClosed();
    await page.getByText('The recording window is closed').waitFor();

    for (const client of server.wss.clients) client.terminate();
    await page.getByText('The session has ended').waitFor();
  });

  it('says on a step why it will not replay, and lets an upload be completed', async () => {
    session.capture({
      type: 'click',
      params: { target: '#pay' },
      outside: { place: 'iframe', url: 'https://pay.example/' },
    });
    const names = ['a.png', 'b.png'];
    session.capture({
      type: 'upload',
      params: { target: '#f', names, files: names, unresolved: ['files'] },
    });
    await page.goto(server.url);
    await page.locator('.step-note', { hasText: 'in an iframe (pay.example)' }).waitFor();

    await page.getByText('2 steps are left out of a run').waitFor();
    const note = page.locator('.step-note', { hasText: 'choose the file' });
    await note.waitFor();
    expect(await page.getByLabel('path to a.png').inputValue()).toBe('');
    await page.getByLabel('path to a.png').fill('./a.png');
    await page.getByLabel('path to b.png').fill('./b.png');
    await page.getByLabel('path to b.png').blur();
    await note.waitFor({ state: 'hidden' });
    await page.getByText('One step is left out of a run').waitFor();
    expect(session.steps[1]?.params.files).toEqual(['./a.png', './b.png']);
    expect(session.steps[1]?.params).not.toHaveProperty('unresolved');
  });

  it('offers the selectors of both ends of a drag', async () => {
    session.capture({
      type: 'drag',
      params: {
        from: '#a',
        to: '#b',
        fromCandidates: ['#a', 'text="A"'],
        toCandidates: ['#b', 'text="B"'],
      },
    });
    await page.goto(server.url);
    await page.getByRole('button', { name: 'drag to', exact: true }).click();
    await page.getByRole('button', { name: 'text="B"' }).click();
    await expect.poll(() => session.steps[0]?.params).toMatchObject({ from: '#a', to: 'text="B"' });
  });

  it('follows a value that is still being typed in the recording window', async () => {
    const typed = (inputValue: string) =>
      session.capture({ type: 'type', params: { target: '#a' }, inputValue, key: 'k1' });
    typed('hel');
    await page.goto(server.url);
    const value = page.getByLabel('value', { exact: true });
    await expect.poll(() => value.inputValue()).toBe('hel');

    typed('hello');
    await expect.poll(() => value.inputValue()).toBe('hello');
    await value.focus();
    await value.blur();
    expect(commands).toEqual([]);
  });
});
