import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    /** Where the built page is served, without a trailing slash. */
    siteUrl: string;
  }
}

async function freePort(): Promise<number> {
  const probe = createServer().listen(0);
  await once(probe, 'listening');
  const address = probe.address();
  probe.close();
  await once(probe, 'close');
  if (address === null || typeof address === 'string') throw new Error('no port to serve on');
  return address.port;
}

/** Serves the production build for the length of the run. */
export default async function setup(project: TestProject) {
  const { root } = project.config;
  // `next start` keeps the pages it has served here, and prefers them to the
  // build's own. `next build` clears them; a build restored from turbo's cache
  // does not, and the tests would read the page of an older build.
  await rm(join(root, '.next/server/route-cache'), { recursive: true, force: true });

  const port = await freePort();
  const server = spawn(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'start', '--port', String(port)],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let output = '';
  await new Promise<void>((resolve, reject) => {
    const read = (chunk: Buffer) => {
      output += chunk;
      if (output.includes('Ready in')) resolve();
    };
    server.stdout.on('data', read);
    server.stderr.on('data', read);
    server.once('exit', (code) => reject(new Error(`next start exited with ${code}\n${output}`)));
  });

  project.provide('siteUrl', `http://localhost:${port}`);
  return () => {
    server.kill();
  };
}
