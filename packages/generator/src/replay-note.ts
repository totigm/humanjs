import type { Step } from './protocol';

/** What the note needs of a step, so exported events can be asked about too. */
export type NotedStep = Pick<Step, 'type' | 'params' | 'outside'>;

function siteOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/**
 * Why a step will not replay as it was recorded, or null when it will.
 *
 * The recorder keeps these steps because the person did them, and a gap in the
 * timeline would not say so. The dashboard shows the note on the step, exported
 * code carries it as a comment, and a run leaves the step out.
 */
export function replayNote(step: NotedStep): string | null {
  if (step.outside) {
    const { place, url } = step.outside;
    const where = place === 'iframe' ? 'an iframe' : 'another tab';
    return `recorded in ${where} (${siteOf(url)}), will not replay: only the main page does`;
  }
  const { unresolved } = step.params;
  if (Array.isArray(unresolved) && unresolved.includes('files')) {
    return 'choose the file: a page never says where the one you picked is';
  }
  const { modifiers } = step.params;
  if (Array.isArray(modifiers) && modifiers.length > 0) {
    const held = modifiers.map((name) => (name === 'Mod' ? 'Ctrl or Cmd' : name)).join(' and ');
    return `done with ${held} held down, will not replay: human.${step.type}() holds no keys`;
  }
  if (step.type === 'type' && typeof step.params.control === 'string') {
    return `will not replay: human.type() cannot set a ${step.params.control} field; use page.locator(...).fill() with this value`;
  }
  return null;
}
