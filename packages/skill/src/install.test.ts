import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installTarget, installTargets } from './install';

const BODY = '# HumanJS\n\nSome guidance.\n';

describe('installTarget', () => {
  let home: string;
  let project: string;

  beforeEach(async () => {
    // `homedir()` reads these, so nothing here can reach the real home.
    home = await mkdtemp(join(tmpdir(), 'humanjs-home-'));
    project = await mkdtemp(join(tmpdir(), 'humanjs-project-'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
    await rm(project, { recursive: true, force: true });
  });

  it('writes each tool’s file where that tool looks for it', async () => {
    const at = async (target: Parameters<typeof installTarget>[0], global: boolean) => {
      const path = await installTarget(target, BODY, project, { global });
      if (path === null) return null;
      expect(await readFile(path, 'utf8')).toContain('Some guidance.');
      return relative(global ? home : project, path);
    };
    expect(await at('claude', false)).toBe(join('.claude', 'skills', 'humanjs', 'SKILL.md'));
    expect(await at('cursor', false)).toBe(join('.cursor', 'rules', 'humanjs.mdc'));
    expect(await at('codex', false)).toBe('AGENTS.md');
    expect(await at('claude', true)).toBe(join('.claude', 'skills', 'humanjs', 'SKILL.md'));
    expect(await at('codex', true)).toBe(join('.codex', 'AGENTS.md'));
    // Cursor keeps its global rules in its settings, not in a file.
    expect(await at('cursor', true)).toBeNull();
  });

  it('keeps the rest of an existing AGENTS.md, however often it runs', async () => {
    const path = join(project, 'AGENTS.md');
    await writeFile(path, '# Project\n\nUse tabs.\n');
    await installTarget('codex', BODY, project);
    const once = await readFile(path, 'utf8');
    await installTarget('codex', BODY, project);
    expect(await readFile(path, 'utf8')).toBe(once);
    expect(once.startsWith('# Project\n\nUse tabs.\n')).toBe(true);
  });

  it('installs and reports the others when one cannot be written', async () => {
    // A file where the folder has to go.
    await writeFile(join(project, '.cursor'), '');
    const report = await installTargets(['claude', 'cursor', 'codex'], BODY, project);
    expect(report.written.map((path) => relative(project, path))).toEqual([
      join('.claude', 'skills', 'humanjs', 'SKILL.md'),
      'AGENTS.md',
    ]);
    expect(report.failed).toEqual([
      { target: 'cursor', reason: expect.stringContaining('.cursor') },
    ]);
    expect(await readFile(join(project, 'AGENTS.md'), 'utf8')).toContain('Some guidance.');
  });
});
