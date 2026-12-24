import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build as bundle } from 'tsup';
import { build as buildDashboard } from 'vite';
import type { TestProject } from 'vitest/node';
import { recorderBundle } from '../recorder-bundle';

declare module 'vitest' {
  export interface ProvidedContext {
    /** Path of the bundled in-page recorder, built for this run. */
    recorderPath: string;
    /** Directory of the built dashboard, built for this run. */
    dashboardDir: string;
  }
}

/**
 * Vitest global setup: build the two things that run in a browser, the recorder
 * and the dashboard, the way they ship but into a directory of their own.
 * Reading `dist/` instead would test whatever was built last, and rebuilding
 * `dist/` would pull it from under anything using it.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const outDir = await mkdtemp(join(tmpdir(), 'humanjs-generator-'));
  const dashboardDir = join(outDir, 'dashboard');
  await bundle({ ...recorderBundle, outDir, config: false, silent: true });
  await buildDashboard({ build: { outDir: dashboardDir }, logLevel: 'error' });
  project.provide('recorderPath', join(outDir, 'injected.js'));
  project.provide('dashboardDir', dashboardDir);
  return () => rm(outDir, { recursive: true, force: true });
}
