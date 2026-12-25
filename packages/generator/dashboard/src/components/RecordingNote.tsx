import type { RecordingStatus } from '../../../src/protocol';

/** `ended` is the dashboard's own: the CLI is gone, and it cannot say so itself. */
const NOTES: Record<RecordingStatus | 'ended', string | null> = {
  live: null,
  full: 'The recording is full, so new actions are not added. Delete steps to go on, or export what you have.',
  closed:
    'The recording window is closed. You can still edit, run and export; press Ctrl+C in the terminal when you are done.',
  ended: 'The session has ended. Changes here are not saved.',
};

/** Says when what the person does no longer becomes a step. */
export function RecordingNote({ status }: { status: RecordingStatus | 'ended' }) {
  const note = NOTES[status];
  return note && <p className="recording-note">{note}</p>;
}
