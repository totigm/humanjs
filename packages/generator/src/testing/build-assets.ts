import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build as bundle } from 'tsdown';
import { build as buildDashboard } from 'vite';
import type { TestProject } from 'vitest/node';
import { recorderBundle } from '../recorder-bundle';

/**
 * Vitest global setup: build the two things that run in a browser, the recorder
 * and the dashboard, the way they ship but into a directory of their own.
 * Reading `dist/` instead would test whatever was built last, and rebuilding
 * `dist/` would pull it from under anything using it.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const outDir = await mkdtemp(join(tmpdir(), 'humanjs-generator-'));
  const dashboardDir = join(outDir, 'dashboard');
  const options = { ...recorderBundle, outDir, config: false, logLevel: 'error' } as const;
  await bundle(options);
  await bundle({
    ...options,
    entry: { selectors: 'src/injected/selectors.ts' },
    globalName: 'selectors',
  });
  await buildDashboard({ build: { outDir: dashboardDir }, logLevel: 'error' });
  project.provide('recorderPath', join(outDir, 'injected.js'));
  project.provide('selectorsPath', join(outDir, 'selectors.js'));
  project.provide('dashboardDir', dashboardDir);
  return () => rm(outDir, { recursive: true, force: true });
}
