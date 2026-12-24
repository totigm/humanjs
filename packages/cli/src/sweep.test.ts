import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CliOptions } from './args';
import { sweep } from './sweep';

const options: CliOptions = { headless: true, viewport: { width: 1, height: 1 }, seed: 's' };
const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };

describe('sweep', () => {
  it('changes no name for a single size', () => {
    expect(sweep({ ...options, record: 'tour.gif' }, [desktop])).toEqual([
      { ...options, record: 'tour.gif', viewport: desktop },
    ]);
  });

  it('puts the size in the name of everything that gets written', () => {
    const runs = sweep({ ...options, record: 'out/flow.spec.ts', outDir: 'shots' }, [
      desktop,
      phone,
    ]);
    expect(runs.map((run) => run.viewport)).toEqual([desktop, phone]);
    expect(runs.map((run) => run.record)).toEqual([
      'out/flow-1440x900.spec.ts',
      'out/flow-390x844.spec.ts',
    ]);
    expect(runs.map((run) => run.outDir)).toEqual([
      join('shots', '1440x900'),
      join('shots', '390x844'),
    ]);
  });

  it('gives check a folder per size without --out, and records nothing unasked', () => {
    const [first] = sweep(options, [desktop, phone]);
    expect(first?.outDir).toBe(join('humanjs-check', '1440x900'));
    expect(first).not.toHaveProperty('record');
    expect(first?.seed).toBe('s');
  });
});
