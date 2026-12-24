import { tmpdir } from 'node:os';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { type ClientMessage, MAX_VALUE } from './protocol';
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

  it('opens from the single-use link, and from the printed one after that', async () => {
    click('#a');
    await page.goto(server.singleUseUrl);
    await expect.poll(details).toEqual(['#a']);
    // The address it ends up at is the full link, so reloading works.
    await page.reload();
    await expect.poll(details).toEqual(['#a']);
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

  it('offers to start something only while nothing is running', async () => {
    click('#a');
    await page.goto(server.url);
    const run = page.getByRole('button', { name: 'Run' });
    const video = page.getByRole('button', { name: 'Export .mp4' });
    await expect.poll(() => run.isEnabled()).toBe(true);

    session.activity = 'export';
    await page.getByText('Exporting the video').waitFor();
    expect(await run.isDisabled()).toBe(true);
    expect(await video.isDisabled()).toBe(true);

    // A dashboard opened halfway through a run did not hear it start.
    session.activity = 'replay';
    await page.getByRole('button', { name: 'Cancel' }).waitFor();
    expect(await video.isDisabled()).toBe(true);

    session.activity = null;
    await expect.poll(() => run.isEnabled()).toBe(true);
    expect(await video.isEnabled()).toBe(true);
  });

  it('takes any edit, however long', async () => {
    session.capture({ type: 'type', params: { target: '#a' }, inputValue: 'short' });
    await page.goto(server.url);
    const value = page.getByRole('textbox', { name: 'value' });
    // Pasting is what cuts a text to the length of the field; `fill` does not.
    await value.selectText();
    await page.keyboard.insertText('é'.repeat(1_500_000));
    await value.blur();

    await expect.poll(() => commands.length).toBe(1);
    await expect.poll(async () => (await details())[0]?.length).toBe(MAX_VALUE + 2);
    expect(await page.getByText('The session has ended').count()).toBe(0);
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
