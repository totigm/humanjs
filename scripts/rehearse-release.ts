/**
 * Takes the packages of this working tree through a whole release, without
 * releasing anything.
 *
 *   pnpm release:rehearse
 *
 * A broken release used to be found by the push to `main` that attempted it.
 * This runs the commands `.github/workflows/release.yml` runs, in the same
 * order, on a throwaway clone:
 *
 *   changeset version       what the "Version Packages" pull request does
 *   install, build          from the lockfile that pull request leaves behind
 *   publish-plan, pack      in the job that has no credentials
 *   publish --from-pack-dir in the job that has them
 *
 * A push to `main` finds the repository in one of two states. With changesets
 * waiting, all of the above runs. The push that publishes is the other one: it
 * merges the "Version Packages" pull request, so there is nothing to version,
 * and CI runs this script on it before anything is released.
 *
 * The registry is a server in this process. It knows no packages, so every
 * public one is planned, packed and published, whatever is already on npm, and
 * it keeps what it receives so the result can be checked. Two flags would look
 * simpler and do not work: `changeset publish` has no dry run, and whether
 * pnpm takes `dry-run` from its environment depends on its version.
 */

import { type SpawnOptions, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const SCOPE = '@humanjs';
const root = join(import.meta.dirname, '..');

interface Manifest {
  name: string;
  version: string;
  private?: boolean;
  publishConfig?: Record<string, string>;
}

/** The part of changesets' `publish-plan.json` this script reads. */
interface PackedPlan {
  plan: { name: string; version: string; tarball: { path: string; integrity: string } }[][];
}

function run(command: string, args: string[], options: SpawnOptions = {}): Promise<string> {
  // Not the sync variants: the registry answers from this same process.
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ...options.env, CI: 'true' }; // No prompts, no spinners.
    const child = spawn(command, args, { stdio: 'inherit', ...options, env });
    let output = '';
    child.stdout?.on('data', (chunk) => {
      output += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(output);
      else reject(new Error(`\`${command} ${args.join(' ')}\` exited with code ${code}.`));
    });
  });
}

const capture = (command: string, args: string[], options: SpawnOptions) =>
  run(command, args, { ...options, stdio: ['ignore', 'pipe', 'inherit'] });

/**
 * Clones HEAD, then lays the working tree over it, so that uncommitted changes
 * are rehearsed too. A clone and not a worktree: `changeset publish` creates
 * tags, and a worktree would leave them in the real repository. For the same
 * reason its `origin` is an empty repository.
 */
async function cloneWorkingTree(into: string): Promise<void> {
  await run('git', ['clone', '--quiet', '--no-tags', root, into]);

  const listed = await capture(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { cwd: root },
  );
  for (const file of listed.split('\0').filter(Boolean)) {
    const target = join(into, file);
    try {
      await mkdir(dirname(target), { recursive: true });
      await cp(join(root, file), target, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await rm(target, { force: true }); // Tracked, and deleted in the working tree.
    }
  }

  const origin = `${into}-origin.git`;
  await run('git', ['init', '--quiet', '--bare', origin]);
  await run('git', ['remote', 'set-url', 'origin', origin], { cwd: into });
  await run('git', ['config', 'user.name', 'Release rehearsal'], { cwd: into });
  await run('git', ['config', 'user.email', 'rehearsal@localhost'], { cwd: into });
}

/** Knows no packages, accepts every upload, and remembers its sha256. */
async function startRegistry() {
  const received = new Map<string, string>();
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      if (request.method !== 'PUT') {
        response.writeHead(404).end('{"error":"Not found"}');
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const [version] = Object.keys(body.versions);
      const [attachment] = Object.values<{ data: string }>(body._attachments);
      const tarball = Buffer.from(attachment?.data ?? '', 'base64');
      const digest = createHash('sha256').update(tarball).digest('base64');
      received.set(`${body.name}@${version}`, `sha256-${digest}`);
      response.writeHead(201).end('{"ok":true}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { host: `127.0.0.1:${port}`, received, close: () => server.close() };
}

async function publicPackages(repo: string): Promise<Manifest[]> {
  const folders = await readdir(join(repo, 'packages'));
  const manifests = await Promise.all(
    folders.map(async (folder): Promise<Manifest> => {
      return JSON.parse(await readFile(join(repo, 'packages', folder, 'package.json'), 'utf8'));
    }),
  );
  return manifests.filter((manifest) => !manifest.private);
}

/**
 * The environment the changesets commands run in: npm's settings come from a
 * file that names our registry and holds no real credential, in place of the
 * developer's own `~/.npmrc`. That file is how actions/setup-node configures
 * the release job too.
 */
async function isolatedEnv(workspace: string, registryHost: string) {
  const npmrc = join(workspace, 'npmrc');
  await writeFile(
    npmrc,
    `${SCOPE}:registry=http://${registryHost}/\n//${registryHost}/:_authToken=\${NODE_AUTH_TOKEN}\n`,
  );
  return { NPM_CONFIG_USERCONFIG: npmrc, NODE_AUTH_TOKEN: 'rehearsal' };
}

/**
 * Refuses to go on unless pnpm itself says it would publish to our registry.
 * Everything after this uploads for real as far as pnpm can tell, and on a
 * maintainer's machine a setting that quietly stopped working would mean npm.
 */
async function assertIsolated(repo: string, env: NodeJS.ProcessEnv, registryHost: string) {
  const configured = await capture('pnpm', ['config', 'get', `${SCOPE}:registry`], {
    cwd: repo,
    env,
  });
  if (configured.trim() !== `http://${registryHost}/`) {
    throw new Error(`pnpm would publish to ${configured.trim()}, not to the rehearsal registry.`);
  }
  for (const { name, publishConfig } of await publicPackages(repo)) {
    const redirect = Object.keys(publishConfig ?? {}).find((key) => key.endsWith('registry'));
    if (redirect || !name.startsWith(`${SCOPE}/`)) {
      throw new Error(`${name} would not be published to the rehearsal registry.`);
    }
  }
}

/** Whether there are changesets that the versions do not include yet. */
async function changesetsWaiting(repo: string): Promise<boolean> {
  const files = await readdir(join(repo, '.changeset'));
  return files.some((file) => file.endsWith('.md') && file !== 'README.md');
}

const step = (title: string) => console.log(`\n▸ ${title}`);

async function rehearse(workspace: string): Promise<void> {
  const repo = join(workspace, 'repo');
  const packDir = join(workspace, 'pack');
  const planFile = join(workspace, 'publish-plan.json');
  const eventsFile = join(workspace, 'changesets-output.ndjson');

  const changeset = (args: string[], env?: NodeJS.ProcessEnv) =>
    run('node', ['node_modules/@changesets/cli/bin.js', ...args], { cwd: repo, env });

  step('Clone the working tree');
  await cloneWorkingTree(repo);

  if (await changesetsWaiting(repo)) {
    step('Version the packages');
    await run(
      'pnpm',
      ['install', '--frozen-lockfile', '--ignore-scripts', '--filter', 'humanjs', '--silent'],
      { cwd: repo },
    );
    await changeset(['version']);
    if (await changesetsWaiting(repo)) {
      throw new Error(
        '`changeset version` left changesets behind. Nothing is published until none are.',
      );
    }
    // This is now the tree that publishes. Rehearse it the way CI will: with
    // its own copy of this script, from the start.
    await run('node', ['scripts/rehearse-release.ts'], { cwd: repo });
    return;
  }

  step('Install and build');
  await run('pnpm', ['install', '--frozen-lockfile', '--silent'], { cwd: repo });
  await run('pnpm', ['build:packages', '--output-logs=errors-only'], { cwd: repo });

  const expected = (await publicPackages(repo)).map(({ name, version }) => `${name}@${version}`);
  const registry = await startRegistry();
  try {
    const env = await isolatedEnv(workspace, registry.host);
    await assertIsolated(repo, env, registry.host);

    step('Plan and pack');
    await changeset(['publish-plan', '--output', planFile], env);
    await changeset(['pack', '--out-dir', packDir, '--from-publish-plan', planFile], env);

    step('Publish the tarballs');
    await changeset(['publish', '--from-pack-dir', packDir], {
      ...env,
      // The release action reads this file to push tags and write the GitHub
      // releases, and creates neither if it is missing.
      CHANGESETS_OUTPUT: eventsFile,
    });
  } finally {
    registry.close();
  }

  const packed: PackedPlan = JSON.parse(await readFile(join(packDir, 'publish-plan.json'), 'utf8'));
  const tagged = (await readFile(eventsFile, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line).tag as string);

  const integrity = new Map(
    packed.plan.flat().map((entry) => [`${entry.name}@${entry.version}`, entry.tarball.integrity]),
  );
  const problems = expected.flatMap((release) => {
    if (!registry.received.has(release)) return `${release} was not published.`;
    if (registry.received.get(release) !== integrity.get(release)) {
      return `${release} was published with different contents than were packed.`;
    }
    return tagged.includes(release) ? [] : `${release} was not tagged.`;
  });
  if (problems.length > 0) throw new Error(problems.join('\n'));

  step(`Rehearsed ${expected.length} packages; nothing left this machine`);
  console.log(expected.map((release) => `  ${release}`).join('\n'));
}

const workspace = await mkdtemp(join(await realpath(tmpdir()), 'humanjs-release-'));
try {
  await rehearse(workspace);
} catch (error) {
  console.error(`\n✗ The release would fail: ${(error as Error).message}`);
  process.exitCode = 1;
} finally {
  await rm(workspace, { recursive: true, force: true });
}
