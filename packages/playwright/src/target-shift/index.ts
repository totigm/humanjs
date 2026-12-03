import type { ActionResult, HumanAction, HumanPlugin, TargetShift } from '@humanjs/core';

/**
 * Turns the shifts reported on an {@link ActionResult} into a sentence a
 * person can act on. Kept in one place so every surface that mentions a
 * shift — today the Playwright Test fixture — says the same thing.
 */

/** `60px down`, `40px right and 12px up`. */
function describeShift(shift: TargetShift): string {
  const parts: string[] = [];
  const dx = Math.round(shift.dx);
  const dy = Math.round(shift.dy);
  if (dx !== 0) parts.push(`${Math.abs(dx)}px ${dx > 0 ? 'right' : 'left'}`);
  if (dy !== 0) parts.push(`${Math.abs(dy)}px ${dy > 0 ? 'down' : 'up'}`);
  // A sub-pixel shift on both axes can clear the tolerance and still round
  // to nothing on each; say so rather than print an empty distance.
  return parts.length > 0 ? parts.join(' and ') : 'less than a pixel';
}

/**
 * Describes what happened to an action's target during the approach.
 *
 * @example
 * describeTargetShifts([{ dx: 0, dy: 60 }]);
 * // → 'target moved 60px down while the cursor was on its way to it'
 */
export function describeTargetShifts(shifts: readonly TargetShift[]): string {
  const [first] = shifts;
  if (!first) return 'target held still';
  if (shifts.length === 1) {
    return `target moved ${describeShift(first)} while the cursor was on its way to it`;
  }
  return `target moved ${shifts.length} times while the cursor was on its way to it (${shifts
    .map(describeShift)
    .join(', then ')})`;
}

/** What the action was aimed at, as it appears in its params. */
function describeAim(action: HumanAction): string {
  const aim = action.params?.target ?? action.params?.from;
  return typeof aim === 'string' && aim.length > 0 ? ` ${aim}` : '';
}

/**
 * A plugin that calls `report` with one line for every action whose target
 * moved under the cursor, and stays silent otherwise.
 *
 * @example
 * createHuman(page, { plugins: [targetShiftReporter(console.warn)] });
 * // click #save: target moved 60px down while the cursor was on its way to it
 */
export function targetShiftReporter(report: (message: string) => void): HumanPlugin {
  return {
    name: 'humanjs:target-shift-reporter',
    afterAction(action: HumanAction, result: ActionResult) {
      if (!result.targetShifts || result.targetShifts.length === 0) return;
      report(`${action.type}${describeAim(action)}: ${describeTargetShifts(result.targetShifts)}`);
    },
  };
}
