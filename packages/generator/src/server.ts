import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { PLACEHOLDER_HTML } from './dashboard-placeholder';
import type { ServerMessage } from './protocol';

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
// The built Vite dashboard lands in dist/dashboard/ (milestone 5). Until it
// exists, the root path falls back to the embedded placeholder.
const DASHBOARD_DIR = join(MODULE_DIR, 'dashboard');

/** Commands are small; the largest is a long captured value being edited. */
const MAX_COMMAND_BYTES = 1024 * 1024;

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function contentTypeFor(filePath: string): string {
  const dot = filePath.lastIndexOf('.');
  const ext = dot === -1 ? '' : filePath.slice(dot).toLowerCase();
  return CONTENT_TYPES[ext] ?? 'application/octet-stream';
}

export interface DashboardServer {
  /**
   * The link to open. Loopback, and ending in this run's token as a fragment:
   * a fragment stays in the browser, so the token is not part of any request
   * for a page or an asset.
   */
  readonly url: string;
  /**
   * A link that leads to `url` once. The program that opens a browser is given
   * this one: what it is started with can be read by everyone on the machine,
   * for as long as it runs.
   */
  readonly singleUseUrl: string;
  /** Underlying WebSocket server — attach `connection` handlers for the live channel. */
  readonly wss: WebSocketServer;
  /** Send a message to every connected dashboard client. */
  broadcast(message: ServerMessage): void;
  close(): Promise<void>;
}

export interface DashboardServerOptions {
  /** Directory of built dashboard assets to serve. Defaults to `dist/dashboard`. */
  readonly dashboardDir?: string;
}

/**
 * Start the local dashboard server, bound to loopback on an OS-assigned port.
 * Serves the built dashboard (or the placeholder) over HTTP and upgrades
 * WebSocket connections on the same port.
 *
 * Loopback keeps the network out, not the other programs and web pages on this
 * machine, and the channel carries everything that was typed while recording.
 * So the WebSocket, the only place data travels, opens for whoever holds the
 * token of this run and comes from the dashboard's own origin. `Host` is
 * checked on every request, which is what ties a request to this address
 * rather than to a name that resolves to it.
 */
export async function createDashboardServer(
  options: DashboardServerOptions = {},
): Promise<DashboardServer> {
  const dashboardDir = options.dashboardDir ?? DASHBOARD_DIR;
  const token = randomBytes(32).toString('base64url');
  let singleUsePath: string | null = `/open/${randomBytes(32).toString('base64url')}`;
  // Known once the port is, which is before the first request can arrive.
  let host = '';

  const http = createServer((req, res) => {
    if (!isOwnAddress(req, host)) {
      res.writeHead(403).end('Unexpected host or origin');
      return;
    }
    if (singleUsePath !== null && req.url === singleUsePath) {
      singleUsePath = null;
      res.writeHead(303, { location: `/#${token}`, 'cache-control': 'no-store' }).end();
      return;
    }
    void serve(dashboardDir, req.url ?? '/', res);
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_COMMAND_BYTES });
  http.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    // A browser always states the origin of a WebSocket, so a missing one is
    // not the dashboard either.
    const allowed =
      isOwnAddress(req, host) &&
      req.headers.origin !== undefined &&
      isToken(new URLSearchParams(req.url?.split('?')[1]).get('token'), token);
    if (!allowed) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (client) => {
      // `ws` reports a malformed or oversized frame as an error on the client.
      // Unhandled, it would end the process and the recording with it.
      client.on('error', () => client.terminate());
      wss.emit('connection', client, req);
    });
  });

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    // Loopback only — this is a local dev tool, never exposed to the network.
    http.listen(0, '127.0.0.1', resolve);
  });

  const address = http.address();
  if (address === null || typeof address === 'string') {
    throw new Error('dashboard server failed to bind to a TCP port');
  }
  host = `127.0.0.1:${address.port}`;

  return {
    url: `http://${host}/#${token}`,
    singleUseUrl: `http://${host}${singleUsePath}`,
    wss,
    broadcast(message) {
      const data = JSON.stringify(message);
      for (const client of wss.clients) {
        if (client.readyState === WebSocket.OPEN) client.send(data);
      }
    },
    close() {
      return new Promise<void>((resolve) => {
        for (const client of wss.clients) client.terminate();
        wss.close(() => {
          http.close(() => resolve());
          // Keep-alive connections would hold `close` open until they time out.
          http.closeAllConnections();
        });
      });
    },
  };
}

/** Whether a request is addressed to this server, and from its own page when it says where from. */
function isOwnAddress(req: IncomingMessage, host: string): boolean {
  if (req.headers.host !== host) return false;
  return req.headers.origin === undefined || req.headers.origin === `http://${host}`;
}

function isToken(candidate: string | null, token: string): boolean {
  if (candidate === null) return false;
  const given = Buffer.from(candidate);
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function serve(dashboardDir: string, rawUrl: string, res: ServerResponse): Promise<void> {
  const pathname = rawUrl.split('?')[0] ?? '/';
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const filePath = normalize(join(dashboardDir, relative));

  // Path-traversal guard: the resolved file must stay inside the dashboard dir.
  if (filePath !== dashboardDir && !filePath.startsWith(dashboardDir + sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }

  try {
    const info = await stat(filePath);
    if (info.isFile()) {
      sendFile(filePath, res);
      return;
    }
  } catch {
    // No such file — fall through to the placeholder / 404.
  }

  // No built dashboard yet (or an unknown path): serve the placeholder at root.
  if (pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PLACEHOLDER_HTML);
    return;
  }
  res.writeHead(404).end('Not found');
}

function sendFile(filePath: string, res: ServerResponse): void {
  const file = createReadStream(filePath);
  file.once('open', () => {
    res.writeHead(200, { 'content-type': contentTypeFor(filePath) });
    file.pipe(res);
  });
  // The file can go away between `stat` and here (a rebuild while running).
  file.once('error', () => {
    if (res.headersSent) res.destroy();
    else res.writeHead(404).end('Not found');
  });
}
