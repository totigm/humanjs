import { Reorder, useDragControls } from 'framer-motion';
import { useEffect, useRef, useState } from 'react';
import {
  type AssertKind,
  type ClientMessage,
  MAX_TEXT,
  MAX_VALUE,
  type ReplayStatus,
  type Step,
} from '../../src/protocol';
import { type Generator, type ReplayResultState, type ReplayStepState, useGenerator } from './api';
import { CodePreview } from './components/CodePreview';
import { FilePaths } from './components/FilePaths';
import { RecordingNote } from './components/RecordingNote';
import { Select } from './components/Select';
import { LeftOutNote, StepNote } from './components/StepNote';

const ASSERT_KINDS: AssertKind[] = ['visible', 'text', 'url'];

function strParam(step: Step, key: string): string {
  const value = step.params[key];
  return typeof value === 'string' ? value : '';
}

function listParam(step: Step, key: string): string[] {
  const value = step.params[key];
  return Array.isArray(value) ? (value as string[]) : [];
}

/** The selectors a step has, and where the recorder's other candidates for each are. */
const SELECTORS = [
  { param: 'target', candidates: 'candidates', label: 'selector' },
  { param: 'from', candidates: 'fromCandidates', label: 'drag from' },
  { param: 'to', candidates: 'toCandidates', label: 'drag to' },
] as const;

function detailFor(step: Step): string {
  const p = step.params;
  if (typeof step.inputValue === 'string') return JSON.stringify(step.inputValue);
  if (typeof p.from === 'string') return `${p.from} → ${String(p.to ?? '')}`;
  if (typeof p.key === 'string') return p.key;
  if (typeof p.url === 'string') return p.url;
  if (Array.isArray(p.values)) return JSON.stringify(p.values);
  if (Array.isArray(p.names)) return p.names.join(', ');
  if (typeof p.within === 'string') return `${strParam(step, 'target')} in ${p.within}`;
  return strParam(step, 'target');
}

function AssertForm({ afterId, send }: { afterId: string; send: Generator['send'] }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<AssertKind>('visible');
  const [target, setTarget] = useState('');
  const [value, setValue] = useState('');

  if (!open) {
    return (
      <button type="button" className="link" onClick={() => setOpen(true)}>
        + assert
      </button>
    );
  }

  const submit = (): void => {
    const message: ClientMessage = {
      type: 'addAssert',
      afterId,
      kind,
      ...(kind !== 'url' && target ? { target } : {}),
      ...(kind !== 'visible' && value ? { value } : {}),
    };
    send(message);
    setOpen(false);
    setTarget('');
    setValue('');
  };

  return (
    <div className="assert-form">
      <Select
        ariaLabel="assertion kind"
        value={kind}
        options={ASSERT_KINDS.map((k) => ({ value: k }))}
        onChange={(v) => setKind(v as AssertKind)}
      />
      {kind !== 'url' && (
        <input
          aria-label="assertion target"
          maxLength={MAX_TEXT}
          placeholder="selector"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
        />
      )}
      {kind !== 'visible' && (
        <input
          aria-label="assertion value"
          maxLength={MAX_VALUE}
          placeholder={kind === 'url' ? 'url' : 'expected text'}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      )}
      <button type="button" onClick={submit}>
        add
      </button>
      <button type="button" className="link" onClick={() => setOpen(false)}>
        cancel
      </button>
    </div>
  );
}

const REPLAY_GLYPH: Record<ReplayStatus, string> = {
  running: '',
  pass: '✓',
  fail: '✗',
  skipped: '–',
};

function StepRow({
  step,
  send,
  replay,
  onDragStart,
  onDragEnd,
}: {
  step: Step;
  send: Generator['send'];
  replay?: ReplayStepState;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const controls = useDragControls();
  const isText = step.type === 'type' || step.type === 'paste';
  const secret = strParam(step, 'secret');
  const label = strParam(step, 'label');

  return (
    <Reorder.Item
      value={step}
      dragListener={false}
      dragControls={controls}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className="step"
      whileDrag={{ scale: 1.015 }}
    >
      <div className="step-head">
        <button
          type="button"
          className="grip"
          aria-label="drag to reorder"
          onPointerDown={(e) => controls.start(e)}
        >
          ⋮⋮
        </button>
        <span className={`kind kind-${step.type}`}>{step.type}</span>
        <span className="detail">{detailFor(step)}</span>
        {replay && (
          <span
            className={`replay-badge ${replay.status}`}
            role="img"
            aria-label={`replay ${replay.status}${replay.reason ? `: ${replay.reason}` : ''}`}
            title={replay.reason ?? replay.error}
          >
            {REPLAY_GLYPH[replay.status]}
          </span>
        )}
        <button
          type="button"
          className="del"
          aria-label="delete step"
          onClick={() => send({ type: 'delete', id: step.id })}
        >
          ✕
        </button>
      </div>
      <StepNote step={step} />

      <div className="step-edit">
        {SELECTORS.map(({ param, candidates, label: name }) => {
          const options = listParam(step, candidates);
          if (options.length < 2) return null;
          return (
            <Select
              key={param}
              className="picker"
              ariaLabel={name}
              value={strParam(step, param)}
              options={options.map((value) => ({ value }))}
              onChange={(value) => send({ type: 'update', id: step.id, patch: { [param]: value } })}
            />
          );
        })}

        {step.type === 'upload' && (
          <FilePaths
            names={listParam(step, 'names')}
            files={listParam(step, 'files')}
            unresolved={listParam(step, 'unresolved').includes('files')}
            onChange={(files) => send({ type: 'update', id: step.id, patch: { files } })}
          />
        )}

        {isText && (
          <input
            // The recorder goes on updating this step while the person types.
            // A new value is a new input, or leaving it would send the old one.
            key={step.inputValue}
            aria-label="value"
            className="value"
            maxLength={MAX_VALUE}
            defaultValue={step.inputValue ?? ''}
            placeholder={step.inputValue === undefined ? '(masked)' : ''}
            onBlur={(e) => {
              // Tabbing through a masked field must leave it masked: sending
              // its empty text would record that the password is "".
              if (e.target.value === (step.inputValue ?? '')) return;
              send({ type: 'update', id: step.id, patch: { inputValue: e.target.value } });
            }}
          />
        )}

        {isText && (
          <label className="secret">
            <input
              type="checkbox"
              checked={secret !== ''}
              onChange={(e) =>
                send({
                  type: 'update',
                  id: step.id,
                  patch: { secret: e.target.checked ? 'SECRET' : null },
                })
              }
            />
            secret
            {secret !== '' && (
              <input
                aria-label="env var name"
                className="env"
                maxLength={MAX_TEXT}
                defaultValue={secret}
                onBlur={(e) =>
                  send({ type: 'update', id: step.id, patch: { secret: e.target.value || null } })
                }
              />
            )}
          </label>
        )}

        <input
          aria-label="label"
          className="label"
          maxLength={MAX_TEXT}
          placeholder="label…"
          defaultValue={label}
          onBlur={(e) => send({ type: 'update', id: step.id, patch: { label: e.target.value } })}
        />

        <AssertForm afterId={step.id} send={send} />
      </div>
    </Reorder.Item>
  );
}

function ReplayBanner({ result, error }: { result: ReplayResultState; error?: string }) {
  const secs = `${(result.durationMs / 1000).toFixed(1)}s`;
  if (result.aborted) return <p className="replay-result aborted">Replay cancelled · {secs}</p>;
  if (result.status === 'pass') {
    const skipped = result.skipped ? ` · ${result.skipped} skipped` : '';
    return (
      <p className="replay-result pass">
        ✓ Passed{skipped} · {secs}
      </p>
    );
  }
  return (
    <p className="replay-result fail">
      ✗ Failed{error ? ` — ${error}` : ''} · {secs}
    </p>
  );
}

export function App() {
  const { state, connected, exportedPath, exportWarning, exportError, replay, send } =
    useGenerator();
  const [order, setOrder] = useState<Step[]>([]);
  const dragging = useRef(false);
  const editorRef = useRef<HTMLElement>(null);
  // Stick to the bottom as steps stream in — but only if the user is already
  // there. If they scrolled up to inspect a step, leave them be.
  const stickBottom = useRef(true);
  const stepCount = state?.steps.length ?? 0;

  // Mirror the server's step order locally so framer-motion can animate
  // reordering. Don't clobber the local order mid-drag: an action captured
  // meanwhile would interrupt it. The reply to our `reorder` brings it in.
  useEffect(() => {
    if (state && !dragging.current) setOrder([...state.steps]);
  }, [state]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: fire on step-count change to autoscroll
  useEffect(() => {
    if (!stickBottom.current) return;
    // Wait for the new row to lay out (framer-motion is mid-animation on the
    // same frame) before measuring scrollHeight, or we stop just short.
    const id = requestAnimationFrame(() => {
      const el = editorRef.current;
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(id);
  }, [stepCount]);

  if (!state) {
    return (
      <main className="empty-state">
        <h1>
          <span className="accent">HumanJS</span> Generator
        </h1>
        <p className="muted">
          {connected
            ? 'Waiting for the session…'
            : 'Not connected. Open this dashboard with the link the generator printed in your terminal.'}
        </p>
      </main>
    );
  }

  const running = replay.running || state.activity === 'replay';
  const canStart = order.length > 0 && !running && state.activity === null;

  return (
    <div className="layout">
      <section
        className="editor"
        ref={editorRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stickBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        <header className="topbar">
          <h1>
            <span className="accent">HumanJS</span> Generator
          </h1>
          <p className="muted target">Recording: {state.targetUrl}</p>
          <RecordingNote status={connected ? state.recording : 'ended'} />
          <LeftOutNote steps={state.steps} />
          <div className="controls">
            <div className="field">
              <span>Personality</span>
              <Select
                ariaLabel="personality"
                value={state.personality}
                options={state.personalities.map((p) => ({ value: p }))}
                onChange={(v) => send({ type: 'setPersonality', personality: v })}
              />
            </div>
            {running ? (
              <button
                type="button"
                className="run running"
                onClick={() => send({ type: 'cancelReplay' })}
              >
                ■ Cancel
              </button>
            ) : (
              <button
                type="button"
                className="run"
                disabled={!canStart}
                onClick={() => send({ type: 'replay' })}
              >
                ▶ Run
              </button>
            )}
            <button type="button" onClick={() => send({ type: 'export', format: 'spec' })}>
              Export .spec.ts
            </button>
            <button type="button" onClick={() => send({ type: 'export', format: 'script' })}>
              Export .ts
            </button>
            <button
              type="button"
              disabled={!canStart}
              onClick={() => send({ type: 'export', format: 'mp4' })}
            >
              Export .mp4
            </button>
            <button
              type="button"
              disabled={!canStart}
              onClick={() => send({ type: 'export', format: 'gif' })}
            >
              Export .gif
            </button>
          </div>
          {state.activity === 'export' && (
            <p className="muted">Exporting the video. You can run the steps when it is done.</p>
          )}
          {replay.result && (
            <ReplayBanner
              result={replay.result}
              error={
                replay.result.failedStepId
                  ? replay.steps[replay.result.failedStepId]?.error
                  : replay.result.error
              }
            />
          )}
          {exportError && (
            <p className="replay-result fail">
              ✗ .{exportError.format} export failed — {exportError.error}
            </p>
          )}
          {exportedPath && (
            <p className={exportWarning ? 'replay-result warn' : 'saved'}>
              {exportWarning
                ? `⚠ Saved ${exportedPath} — partial: ${exportWarning}`
                : `Saved ${exportedPath}`}
            </p>
          )}
        </header>

        {order.length === 0 ? (
          <p className="muted hint">
            No steps yet — interact with the Chromium window. Drag the handle to reorder.
          </p>
        ) : (
          <Reorder.Group axis="y" values={order} onReorder={setOrder} className="steps">
            {order.map((step) => (
              <StepRow
                key={step.id}
                step={step}
                send={send}
                replay={replay.steps[step.id]}
                onDragStart={() => {
                  dragging.current = true;
                }}
                onDragEnd={() => {
                  dragging.current = false;
                  send({ type: 'reorder', ids: order.map((s) => s.id) });
                }}
              />
            ))}
          </Reorder.Group>
        )}
      </section>

      <section className="preview">
        <header className="preview-head">
          <span className="muted">Live preview · spec</span>
        </header>
        <CodePreview code={state.code} />
      </section>
    </div>
  );
}
