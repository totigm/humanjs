/**
 * Installs the packed packages in an empty project and uses them, the way
 * somebody who just ran `npm install` does.
 *
 *   pnpm check:packed          packs the working tree; build first
 *   node scripts/smoke-packed.ts <folder with tarballs>
 *
 * Inside the workspace a package resolves its siblings, its peers and even its
 * undeclared dependencies through pnpm's links, so neither the tests nor
 * publint notice a tarball that cannot be loaded.
 */

import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { capture, type Manifest, publicPackages, readManifest, root, run } from './workspace.ts';

const TIMEOUT_MS = 30_000;

async function packAll(into: string): Promise<void> {
  for (const { folder, manifest } of await publicPackages(root)) {
    const file = `${manifest.name.replace('@', '').replace('/', '-')}-${manifest.version}.tgz`;
    await run('pnpm', ['pack', '--out', join(into, file)], { cwd: folder, stdio: 'ignore' });
  }
}

async function installInEmptyProject(project: string, tarballs: string[]): Promise<Manifest[]> {
  await writeFile(join(project, 'package.json'), '{ "private": true }\n');
  // npm and not pnpm: it is what most people use, and the stricter judge of
  // peer ranges. `@playwright/test` is an optional peer that only the
  // `@humanjs/playwright/test` entry needs. Nothing here opens a browser or
  // encodes a video, so the install scripts would be downloads for nothing.
  const { devDependencies } = await readManifest(join(root, 'packages/playwright'));
  const playwrightTest = `@playwright/test@${devDependencies?.['@playwright/test']}`;
  await run(
    'npm',
    ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'].concat(
      tarballs,
      playwrightTest,
    ),
    { cwd: project },
  );

  const lockfile = await readFile(join(project, 'node_modules/.package-lock.json'), 'utf8');
  const installed: Record<string, { resolved?: string }> = JSON.parse(lockfile).packages;
  const ours = Object.entries(installed).filter(([path]) => /\/@humanjs\/[^/]+$/.test(path));
  for (const [path, { resolved }] of ours) {
    if (!resolved?.startsWith('file:')) {
      throw new Error(
        `${path} came from ${resolved}: a tarball asks for a version of it that is not among them.`,
      );
    }
  }
  if (ours.length !== tarballs.length) {
    throw new Error(`Expected ${tarballs.length} @humanjs packages, npm installed ${ours.length}.`);
  }
  return Promise.all(ours.map(([path]) => readManifest(join(project, path))));
}

/** Loads one entry point as ESM and as CJS. Both have to offer the same names. */
async function checkEntry(project: string, manifest: Manifest, subpath: string): Promise<void> {
  const specifier = join(manifest.name, subpath);
  const names = 'console.log(JSON.stringify([Object.keys(entry).sort(), entry.VERSION ?? null]))';
  const load = async (type: string, code: string) => {
    const args = [`--input-type=${type}`, '--eval', `${code}; ${names}`];
    const output = await capture('node', args, { cwd: project, timeout: TIMEOUT_MS });
    return JSON.parse(output) as [string[], string | null];
  };
  const [esm, version] = await load('module', `import * as entry from '${specifier}'`);
  const [cjs] = await load('commonjs', `const entry = require('${specifier}')`);

  if (esm.length === 0) throw new Error(`${specifier} exports nothing.`);
  if (esm.join() !== cjs.join()) {
    throw new Error(`${specifier} exports [${esm}] as ESM and [${cjs}] as CJS.`);
  }
  if (version !== null && version !== manifest.version) {
    throw new Error(`${specifier} says it is version ${version}; it is ${manifest.version}.`);
  }
}

/** An MCP server has no `--help`: it starts, and answers the first message of the protocol. */
function checkMcpServer(bin: string, project: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = spawn(bin, { cwd: project, stdio: ['pipe', 'pipe', 'inherit'] });
    const timeout = setTimeout(() => server.kill(), TIMEOUT_MS);
    let answered = false;
    createInterface({ input: server.stdout }).once('line', (line) => {
      answered = JSON.parse(line).result?.serverInfo?.name !== undefined;
      server.kill();
    });
    server.on('error', reject);
    server.on('close', () => {
      clearTimeout(timeout);
      if (answered) resolve();
      else reject(new Error(`${bin} did not answer an MCP initialize request.`));
    });
    const params = {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'smoke', version: '0.0.0' },
    };
    const request = { jsonrpc: '2.0', id: 1, method: 'initialize', params };
    server.stdin.write(`${JSON.stringify(request)}\n`);
  });
}

async function checkBin(project: string, name: string): Promise<void> {
  // Through node_modules/.bin, so that the shebang and the file mode count.
  const bin = join(project, 'node_modules/.bin', name);
  if (name === 'humanjs-mcp') return checkMcpServer(bin, project);
  const help = await capture(bin, ['--help'], { cwd: project, timeout: TIMEOUT_MS });
  if (help.trim() === '') throw new Error(`\`${name} --help\` printed nothing.`);
}

async function smoke(workspace: string, given: string | undefined): Promise<void> {
  const folder = given ?? workspace;
  if (!given) await packAll(folder);
  const tarballs = (await readdir(folder))
    .filter((file) => file.endsWith('.tgz'))
    .map((file) => join(folder, file));
  if (tarballs.length === 0) throw new Error(`No tarballs in ${folder}.`);

  const project = await mkdtemp(join(workspace, 'project-'));
  const failures: string[] = [];
  for (const manifest of await installInEmptyProject(project, tarballs)) {
    const entries = Object.keys(manifest.exports ?? {}).filter((key) => key !== './package.json');
    const checks = [
      ...entries.map((entry) => ({
        what: join(manifest.name, entry),
        done: checkEntry(project, manifest, entry),
      })),
      ...Object.keys(manifest.bin ?? {}).map((bin) => ({
        what: `${bin} (${manifest.name})`,
        done: checkBin(project, bin),
      })),
    ];
    if (checks.length === 0) failures.push(`${manifest.name} offers neither an entry nor a bin.`);
    for (const { what, done } of checks) {
      try {
        await done;
        console.log(`  ✓ ${what}`);
      } catch (error) {
        console.log(`  ✗ ${what}`);
        failures.push((error as Error).message);
      }
    }
  }
  if (failures.length > 0) throw new Error(failures.join('\n'));
}

const workspace = await mkdtemp(join(await realpath(tmpdir()), 'humanjs-packed-'));
try {
  await smoke(workspace, process.argv[2]);
} catch (error) {
  console.error(`\n✗ The packed packages do not work:\n${(error as Error).message}`);
  process.exitCode = 1;
} finally {
  await rm(workspace, { recursive: true, force: true });
}
