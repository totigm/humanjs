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

  it('says when the recording window closes, and when the session ends', async () => {
    await page.goto(server.url);
    session.recordingClosed();
    await page.getByText('The recording window is closed').waitFor();

    for (const client of server.wss.clients) client.terminate();
    await page.getByText('The session has ended').waitFor();
  });
});
