import type { TimelineEvent } from '@humanjs/playwright';
import { describe, expect, it } from 'vitest';
import { type ExportFormat, formatFromFilename, generateCode } from './export';

function ev(
  type: string,
  params: Record<string, unknown> = {},
  inputValue?: string,
): TimelineEvent {
  return {
    type,
    params,
    tMs: 0,
    durationMs: 0,
    ...(inputValue === undefined ? {} : { inputValue }),
  };
}

describe('formatFromFilename', () => {
  const cases: [string, ExportFormat][] = [
    ['checkout.spec.ts', 'spec'],
    ['login.test.ts', 'spec'],
    ['flow.spec.tsx', 'spec'],
    ['replay.ts', 'script'],
    ['demo.mts', 'script'],
  ];
  for (const [name, expected] of cases) {
    it(`maps ${name} → ${expected}`, () => {
      expect(formatFromFilename(name)).toBe(expected);
    });
  }
});

describe('generateCode', () => {
  it('emits a fixture-based spec for the spec format', () => {
    const out = generateCode([ev('click', { target: 'role=button[name="Go"]' })], {
      format: 'spec',
    });
    expect(out).toContain("import { test } from '@humanjs/playwright/test';");
    expect(out).toContain('await human.click(\'role=button[name="Go"]\');');
  });

  it('emits a standalone script for the script format', () => {
    const out = generateCode([ev('click', { target: '#go' })], { format: 'script' });
    expect(out).toContain("import { chromium, createHuman } from '@humanjs/playwright';");
    expect(out).toContain("await human.click('#go');");
  });

  it('carries the chosen personality into the spec', () => {
    const out = generateCode([ev('click', { target: '#go' })], {
      format: 'spec',
      personality: 'distracted',
    });
    expect(out).toContain("personality: 'distracted',");
  });

  it('reads a secret-flagged field from the environment', () => {
    const out = generateCode([ev('type', { target: '#token', secret: 'API_TOKEN' }, 'shhh')], {
      format: 'spec',
    });
    expect(out).toContain("await human.type('#token', fromEnv('API_TOKEN'));");
    expect(out).not.toContain('shhh');
  });

  it('does so even when the password value was masked', () => {
    const out = generateCode([ev('type', { target: '#pw', secret: 'APP_PASSWORD' })], {
      format: 'spec',
    });
    expect(out).toContain("fromEnv('APP_PASSWORD')");
  });

  it('renders user assertions through the shared codegen', () => {
    const out = generateCode(
      [ev('click', { target: '#go' }), ev('assert', { kind: 'url', value: '/done' })],
      { format: 'spec' },
    );
    expect(out).toContain("await expect(page).toHaveURL('/done');");
  });

  it('exports a step that will not replay as a comment, under one that says why', () => {
    const out = generateCode(
      [
        {
          ...ev('click', { target: '#pay', label: 'pay' }),
          outside: { place: 'iframe', url: 'https://pay.example/' },
        },
        ev('type', { target: '#day', control: 'date' }, '2026-03-09'),
        ev('click', { target: '#next' }),
      ],
      { format: 'script' },
    );
    expect(out).toContain("\n  await human.click('#next');\n");
    expect(out).toMatch(
      /\/\/ pay \(recorded in an iframe \(pay\.example\), will not replay.*\n {2}\/\/ await human\.click\('#pay'\);\n/,
    );
    expect(out).toMatch(
      /\/\/ will not replay: human\.type\(\) cannot set a date field.*\n {2}\/\/ await human\.type\('#day', '2026-03-09'\);\n/,
    );
    expect(out).not.toContain('unsupported');
  });

  it('leaves the assertion of a step that will not replay out with it', () => {
    const typed = ev('type', { target: '#card' }, 'line\n  await human.click("#x");');
    const outside = { place: 'iframe', url: 'https://pay.example/' } as const;
    const out = generateCode([{ ...typed, outside, fieldValue: 'x' }], { format: 'spec' });
    const live = out.split('\n').filter((line) => /^ *await /.test(line));
    expect(live).toEqual([]);
    expect(out).toMatch(/\/\/ await human\.type\('#card'/);
  });

  it('names the files of an upload that has no paths yet, and uses the paths once it has', () => {
    const upload = { target: '#f', names: ['a.png'], files: ['a.png'] };
    const pending = generateCode([ev('upload', { ...upload, unresolved: ['files'] })], {
      format: 'script',
    });
    expect(pending).toMatch(/\/\/ choose the file.*\n {2}\/\/ .*\bupload\b.*a\.png/);

    const chosen = generateCode([ev('upload', { ...upload, files: ['./fixtures/a.png'] })], {
      format: 'script',
    });
    expect(chosen).toContain("await human.upload('#f', ['./fixtures/a.png']);");
    expect(chosen).not.toContain('choose the file');
  });
});
