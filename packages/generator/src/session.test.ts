import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RETRACT } from './capture/types';
import { createDashboardServer, type DashboardServer } from './server';
import { Session, type SessionOptions } from './session';
import { DashboardClient } from './testing/dashboard-client';
import { MAX_STEPS } from './timeline-store';

const click = (target: string) => ({ type: 'click', params: { target, candidates: [target] } });

describe('Session', () => {
  let outputDir: string;
  let server: DashboardServer;
  let session: Session;
  let dashboard: DashboardClient;
  const browser = {
    replay: vi.fn(),
    cancelReplay: vi.fn(),
    exportVideo: vi.fn(),
  };

  const open = async (options: Partial<SessionOptions> = {}): Promise<void> => {
    session = new Session({
      targetUrl: 'https://app.example',
      server,
      outputDir,
      ...browser,
      ...options,
    });
    dashboard = await DashboardClient.open(server.url);
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    outputDir = mkdtempSync(join(tmpdir(), 'humanjs-session-'));
    server = await createDashboardServer();
  });

  afterEach(async () => {
    dashboard.close();
    session.close();
    await server.close();
    rmSync(outputDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  /** The state once it shows these targets, in this order. */
  const targets = (...expected: string[]) =>
    dashboard.next(
      'state',
      ({ steps }) =>
        JSON.stringify(steps.map((step) => step.params.target)) === JSON.stringify(expected),
    );

  it('greets a dashboard with the whole session, and tells it of every action', async () => {
    await open();
    expect(await dashboard.next('state')).toMatchObject({
      targetUrl: 'https://app.example',
      recording: 'live',
      steps: [],
      personality: 'careful',
    });

    session.capture(click('#a'));
    session.capture(click('#b'));
    const state = await targets('#a', '#b');
    expect(state.code).toContain("await human.click('#b');");
  });

  it('applies every editing command', async () => {
    await open();
    session.capture(click('#a'));
    session.capture(click('#b'));
    session.capture({ type: 'type', params: { target: '#c' }, inputValue: 'x' });
    const { steps } = await targets('#a', '#b', '#c');
    const [a, b, c] = steps.map((step) => step.id) as [string, string, string];

    dashboard.send({ type: 'move', id: c, toIndex: 0 });
    await targets('#c', '#a', '#b');

    dashboard.send({ type: 'reorder', ids: [b, a, c] });
    await targets('#b', '#a', '#c');

    dashboard.send({ type: 'delete', id: b });
    await targets('#a', '#c');

    dashboard.send({
      type: 'update',
      id: c,
      patch: { target: '#d', inputValue: 'y', label: 'name' },
    });
    const updated = await targets('#a', '#d');
    expect(updated.steps[1]).toMatchObject({ inputValue: 'y', params: { label: 'name' } });

    dashboard.send({ type: 'addAssert', afterId: a, kind: 'visible', target: '#ok' });
    await targets('#a', '#ok', '#d');

    dashboard.send({ type: 'setPersonality', personality: 'fast' });
    const switched = await dashboard.next('state', (state) => state.personality === 'fast');
    expect(switched.code).toContain("personality: 'fast'");
  });

  it('refuses what is not a command by saying how things stand', async () => {
    await open();
    session.capture(click('#a'));
    const { steps } = await targets('#a');

    for (const message of [
      'not json',
      '{}',
      { type: 'delete' },
      { type: 'export', format: 'exe' },
      { type: 'update', id: steps[0]?.id, patch: { target: 7 } },
    ]) {
      dashboard.send(message);
      expect((await dashboard.next('state')).steps).toEqual(steps);
    }
    expect(browser.exportVideo).not.toHaveBeenCalled();
  });

  it('hands over what needs a browser', async () => {
    await open();
    dashboard.send({ type: 'replay' });
    dashboard.send({ type: 'export', format: 'mp4' });
    dashboard.send({ type: 'cancelReplay' });
    await vi.waitFor(() => expect(browser.cancelReplay).toHaveBeenCalledOnce());
    expect(browser.replay).toHaveBeenCalledOnce();
    expect(browser.exportVideo).toHaveBeenCalledWith('mp4');
  });

  it('exports code to the output directory', async () => {
    await open();
    session.capture(click('#a'));
    dashboard.send({ type: 'export', format: 'spec' });
    const { path } = await dashboard.next('exported');
    expect(path).toBe(join(outputDir, 'humanjs-recording.spec.ts'));
    expect(readFileSync(path, 'utf8')).toContain("await human.click('#a');");
  });

  it('reports an export it could not write, and goes on', async () => {
    await open({ outputDir: join(outputDir, 'missing') });
    session.capture(click('#a'));
    for (const format of ['spec', 'script'] as const) {
      dashboard.send({ type: 'export', format });
      const failure = await dashboard.next('exportFailed');
      expect(failure.format).toBe(format);
      expect(failure.error).toContain('ENOENT');
    }

    session.capture(click('#b'));
    await targets('#a', '#b');
  });

  it('stops at the step limit, says so, and goes on when there is room', async () => {
    await open();
    const typed = (inputValue: string) =>
      session.capture({ type: 'type', params: { target: '#name' }, inputValue, key: 'name' });
    typed('a');
    for (let i = 1; i < MAX_STEPS + 5; i += 1) session.capture(click(`#s${i}`));
    // A step that is there can go on changing. That is no news of the limit.
    typed('ad');
    typed('ada');

    const full = await dashboard.next('state', (state) => state.steps.length > 0);
    expect(full.steps).toHaveLength(MAX_STEPS);
    expect(full.recording).toBe('full');
    expect(full.steps[0]?.inputValue).toBe('ada');
    const warnings = () => vi.mocked(console.warn).mock.calls.flat().join('\n');
    expect(warnings().match(/The recording is full/g)).toHaveLength(1);

    dashboard.send({ type: 'delete', id: full.steps[0]?.id ?? '' });
    await dashboard.next('state', (state) => state.recording === 'live');
    session.capture(click('#after'));
    const last = await dashboard.next('state', (state) => state.recording === 'full');
    expect(last.steps.at(-1)?.params.target).toBe('#after');
  });

  it('stays usable after the recording window closes', async () => {
    await open();
    session.capture(click('#a'));
    session.recordingClosed();
    await dashboard.next('state', (state) => state.recording === 'closed');

    dashboard.send({ type: 'export', format: 'script' });
    expect((await dashboard.next('exported')).path).toContain('humanjs-recording.ts');
  });

  it('gives a replay steps that later edits do not move', async () => {
    await open();
    session.capture(click('#a'));
    session.capture(click('#b'));
    const steps = session.runnable.list();
    const [first] = steps;

    dashboard.send({ type: 'move', id: first?.id ?? '', toIndex: 1 });
    dashboard.send({ type: 'addAssert', afterId: null, kind: 'url', value: '/' });
    await dashboard.next('state', (state) => state.steps.length === 3);
    session.capture(click('#c'));

    expect(steps.map((step) => step.params.target)).toEqual(['#a', '#b']);
  });

  it('takes back a step the recorder changed its mind about', async () => {
    await open();
    session.capture({ ...click('#a'), key: 'k1' });
    session.capture({ ...click('#b'), key: 'k2' });
    session.capture({ type: RETRACT, params: {}, key: 'k2' });
    await targets('#a');
  });

  it('leaves out of a replay what cannot be replayed', async () => {
    await open();
    session.capture(click('#a'));
    session.capture({ ...click('#b'), outside: { place: 'iframe', url: 'https://pay.example' } });
    session.capture({
      type: 'upload',
      params: { target: '#c', names: ['a.png'], files: ['a.png'], unresolved: ['files'] },
    });
    expect(session.steps).toHaveLength(3);
    expect(session.runnable.list().map((step) => step.params.target)).toEqual(['#a']);
  });
});
