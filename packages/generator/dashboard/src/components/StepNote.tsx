import type { Step } from '../../../src/protocol';
import { replayNote } from '../../../src/replay-note';

/** Says how many steps a run leaves out, so that a pass is not read as covering them. */
export function LeftOutNote({ steps }: { steps: readonly Step[] }) {
  const count = steps.filter((step) => replayNote(step) !== null).length;
  if (count === 0) return null;
  return (
    <p className="recording-note">
      {count === 1
        ? 'One step is left out of a run. Its note says why.'
        : `${count} steps are left out of a run. Their notes say why.`}
    </p>
  );
}

/** Says why a step will not replay, on the ones that will not. */
export function StepNote({ step }: { step: Step }) {
  const note = replayNote(step);
  return note && <p className="step-note">{note}</p>;
}
