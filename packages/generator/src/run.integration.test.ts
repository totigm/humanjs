import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { type OpenSession, openSession } from './run';
import { DashboardClient } from './testing/dashboard-client';
import { type Site, serveSite } from './testing/site';

const PAGE = '<!doctype html><title>shop</title><button>Add to cart</button>';

/** A whole session in a real browser, watched by a dashboard client. */
describe('openSession', () => {
  const onRecordingClosed = vi.fn();
  let site: Site;
  let outputDir: string;
  let session: OpenSession;
  let dashboard: DashboardClient;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    outputDir = mkdtempSync(join(tmpdir(), 'humanjs-run-'));
    site = await serveSite({ '/': PAGE });
    session = await openSession(site.origin, {
      headless: true,
      outputDir,
      recorderPath: inject('recorderPath'),
      onRecordingClosed,
    });
    dashboard = await DashboardClient.open(session.url);
    await session.page.goto(site.origin);
    await session.page.getByRole('button').click();
    await dashboard.next('state', ({ steps }) => steps.some((step) => step.type === 'click'));
  });

  afterEach(async () => {
    dashboard.close();
    await session.close();
    await site.close();
    rmSync(outputDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  for (const how of ['the window', 'the whole browser'] as const) {
    it(`keeps the recording when the person closes ${how}`, async () => {
      if (how === 'the window') await session.page.close();
      else await session.page.context().browser()?.close();

      await dashboard.next('state', (state) => state.recording === 'closed');
      expect(onRecordingClosed).toHaveBeenCalledOnce();

      dashboard.send({ type: 'export', format: 'spec' });
      const { path } = await dashboard.next('exported');
      expect(readFileSync(path, 'utf8')).toContain('Add to cart');

      dashboard.send({ type: 'replay' });
      expect(await dashboard.next('replayDone')).toMatchObject({ status: 'pass' });
    });
  }

  it('can start the next run as soon as it says that one is over', async () => {
    for (let run = 0; run < 2; run += 1) {
      dashboard.send({ type: 'replay' });
      expect(await dashboard.next('replayDone')).toMatchObject({ status: 'pass' });
    }
  });

  it('says that it is busy with a video export until it is done', { timeout: 60_000 }, async () => {
    dashboard.send({ type: 'export', format: 'gif' });
    await dashboard.next('state', (state) => state.activity === 'export');
    // However it ended: without ffmpeg on this machine it fails.
    await dashboard.next('state', (state) => state.activity === null);

    dashboard.send({ type: 'replay' });
    expect(await dashboard.next('replayDone')).toMatchObject({ status: 'pass' });
  });

  it('is not a closed recording when the session itself ends', async () => {
    await session.close();
    expect(onRecordingClosed).not.toHaveBeenCalled();
  });
});
