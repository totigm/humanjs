/** What the scripts in this folder share: running commands, and reading the public packages. */

import { type SpawnOptions, spawn } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const root = join(import.meta.dirname, '..');

export interface Manifest {
  name: string;
  version: string;
  private?: boolean;
  exports?: Record<string, unknown>;
  bin?: Record<string, string>;
  devDependencies?: Record<string, string>;
  publishConfig?: Record<string, string>;
}

export async function readManifest(folder: string): Promise<Manifest> {
  return JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'));
}

/** The packages under `packages/` that go to npm, with the folder each lives in. */
export async function publicPackages(
  repo: string,
): Promise<{ folder: string; manifest: Manifest }[]> {
  const names = await readdir(join(repo, 'packages'));
  const all = await Promise.all(
    names.map(async (name) => {
      const folder = join(repo, 'packages', name);
      return { folder, manifest: await readManifest(folder) };
    }),
  );
  return all.filter(({ manifest }) => !manifest.private);
}

export function run(command: string, args: string[], options: SpawnOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ...options.env, CI: 'true' }; // No prompts, no spinners.
    const child = spawn(command, args, { stdio: 'inherit', ...options, env });
    let output = '';
    child.stdout?.on('data', (chunk) => {
      output += chunk;
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) resolve(output);
      else {
        const ending = signal ? `was stopped by ${signal}` : `exited with code ${code}`;
        reject(new Error(`\`${[command, ...args].join(' ')}\` ${ending}.`));
      }
    });
  });
}

export const capture = (command: string, args: string[], options: SpawnOptions) =>
  run(command, args, { ...options, stdio: ['ignore', 'pipe', 'inherit'] });
