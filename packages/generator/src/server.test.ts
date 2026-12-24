import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { type IncomingMessage, request } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { DashboardServer } from './server';
import { createDashboardServer } from './server';
import { DashboardClient } from './testing/dashboard-client';

/** One request written byte for byte, since `fetch` tidies the path before sending it. */
function rawRequest(host: string, head: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const [address, port] = host.split(':');
    let response = '';
    const socket = connect(Number(port), address, () => socket.write(`${head}\r\n\r\n`));
    socket.on('data', (chunk) => {
      response += chunk.toString();
    });
    socket.on('end', () => resolve(response));
    socket.on('error', reject);
  });
}

/** How the server answers a WebSocket opened like this: `open`, or the HTTP status. */
function openSocket(url: string, origin?: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = new WebSocket(url, origin === undefined ? {} : { origin });
    socket.once('open', () => {
      socket.close();
      resolve('open');
    });
    socket.once('unexpected-response', (_request, response: IncomingMessage) => {
      resolve(String(response.statusCode));
    });
    socket.once('error', () => resolve('error'));
  });
}

describe('createDashboardServer', () => {
  let server: DashboardServer;
  let origin: string;
  let host: string;
  let token: string;

  beforeEach(async () => {
    server = await createDashboardServer();
    ({ origin, host } = new URL(server.url));
    token = new URL(server.url).hash.slice(1);
  });

  afterEach(async () => {
    await server.close();
  });

  it('binds to loopback on an OS-assigned port, with a token of its own in the link', async () => {
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#[\w-]{43}$/);

    const other = await createDashboardServer();
    expect(new URL(other.url).hash).not.toBe(new URL(server.url).hash);
    await other.close();
  });

  it('serves the placeholder dashboard at the root', async () => {
    const res = await fetch(server.url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(await res.text()).toContain('HumanJS');
  });

  it('404s an unknown asset (no built dashboard yet)', async () => {
    const res = await fetch(`${origin}/does-not-exist.js`);
    expect(res.status).toBe(404);
  });

  it('broadcasts a message to connected clients', async () => {
    const client = await DashboardClient.open(server.url);
    server.broadcast({ type: 'exported', path: '/tmp/out.spec.ts' });
    expect(await client.next('exported')).toEqual({ type: 'exported', path: '/tmp/out.spec.ts' });
    client.close();
  });

  it("opens the channel for this run's dashboard only", async () => {
    const valid = `ws://${host}/?token=${token}`;
    expect(await openSocket(valid, origin)).toBe('open');

    expect(await openSocket(`ws://${host}/`, origin)).toBe('401');
    expect(await openSocket(`ws://${host}/?token=`, origin)).toBe('401');
    expect(await openSocket(`ws://${host}/?token=${'x'.repeat(token.length)}`, origin)).toBe('401');
    expect(await openSocket(valid, 'https://example.com')).toBe('401');
    expect(await openSocket(valid)).toBe('401');
  });

  it('leads to the dashboard once from the link another program is given', async () => {
    expect(server.singleUseUrl).not.toContain(token);
    const open = () => fetch(server.singleUseUrl, { redirect: 'manual' });

    const first = await open();
    expect(first.status).toBe(303);
    expect(new URL(first.headers.get('location') ?? '', origin).href).toBe(server.url);

    const second = await open();
    expect(second.status).toBe(404);
    expect(second.headers.get('location')).toBeNull();
  });

  it('answers only requests addressed to it', async () => {
    const get = (headers: Record<string, string>): Promise<number | undefined> =>
      new Promise((resolve, reject) => {
        request(origin, { headers }, (res) => {
          res.resume();
          resolve(res.statusCode);
        })
          .on('error', reject)
          .end();
      });

    expect(await get({ host })).toBe(200);
    expect(await get({ host, origin })).toBe(200);
    expect(await get({ host: 'example.com' })).toBe(403);
    expect(await get({ host, origin: 'https://example.com' })).toBe(403);

    const upgrade = await rawRequest(
      host,
      [
        `GET /?token=${token} HTTP/1.1`,
        'Host: example.com',
        `Origin: ${origin}`,
        'Connection: Upgrade',
        'Upgrade: websocket',
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      ].join('\r\n'),
    );
    expect(upgrade).toMatch(/^HTTP\/1\.1 401 /);
  });

  it('drops a client that sends a frame it cannot read, and stays up', async () => {
    const socket = new WebSocket(`ws://${host}/?token=${token}`, { origin });
    await new Promise((resolve) => socket.once('open', resolve));
    const closed = new Promise((resolve) => socket.once('close', resolve));
    socket.on('error', () => {});
    socket.send('x'.repeat(2 * 1024 * 1024));
    await closed;

    expect((await fetch(origin)).status).toBe(200);
  });
});

describe('createDashboardServer with a built dashboard', () => {
  let root: string;
  let server: DashboardServer;
  let origin: string;
  let host: string;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'humanjs-dash-'));
    const dir = join(root, 'dashboard');
    mkdirSync(join(dir, 'assets'), { recursive: true });
    writeFileSync(
      join(dir, 'index.html'),
      '<!doctype html><title>app</title><div id="root"></div>',
    );
    writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');
    writeFileSync(join(root, 'outside.txt'), 'not part of the dashboard');
    server = await createDashboardServer({ dashboardDir: dir });
    ({ origin, host } = new URL(server.url));
  });

  afterEach(async () => {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('serves the built index.html at the root', async () => {
    const res = await fetch(origin);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('id="root"');
  });

  it('serves built assets with the right content type', async () => {
    const res = await fetch(`${origin}/assets/app.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('javascript');
    expect(await res.text()).toBe('console.log(1)');
  });

  it('serves nothing from outside the dashboard directory', async () => {
    const get = (path: string): Promise<string> =>
      rawRequest(host, `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close`);

    // The same request for a file that is inside, so the 403s are about the path.
    expect(await get('/assets/app.js')).toMatch(/^HTTP\/1\.1 200 /);
    for (const path of ['/../outside.txt', '/assets/../../outside.txt', '//../outside.txt']) {
      const response = await get(path);
      expect(response).toMatch(/^HTTP\/1\.1 403 /);
      expect(response).not.toContain('not part of the dashboard');
    }
  });
});
