import ts from '@typescript/typescript6';
import { describe, expect, it } from 'vitest';
import { blend, resolvePersonality } from '../index';
import { generateHumanJS, generatePlaywrightTest } from './codegen';
import type { Timeline, TimelineEvent } from './index';
import { asExtension } from './settings';

function timeline(events: TimelineEvent[], overrides: Partial<Timeline> = {}): Timeline {
  return {
    version: 1,
    personality: 'careful',
    seed: 'seed-1',
    speed: 'human',
    durationMs: 1000,
    events,
    ...overrides,
  };
}

function ev(
  type: string,
  params: Record<string, unknown> = {},
  extra: Partial<TimelineEvent> = {},
): TimelineEvent {
  return { type, params, tMs: 0, durationMs: 10, ...extra };
}

describe('generateHumanJS', () => {
  it('emits a runnable scaffold with createHuman options from the timeline', () => {
    const out = generateHumanJS(timeline([ev('goto', { url: 'https://example.com' })]));
    expect(out).toContain("import { chromium, createHuman } from '@humanjs/playwright';");
    expect(out).toContain('async function main() {');
    expect(out).toContain("personality: 'careful',");
    expect(out).toContain("seed: 'seed-1',");
    expect(out).toContain("speed: 'human',");
    expect(out).toContain("await human.goto('https://example.com');");
    expect(out).toContain('await browser.close();');
    expect(out).toContain('main();');
  });

  it('omits the seed line when seed is null', () => {
    const out = generateHumanJS(timeline([ev('click', { target: 'Sign in' })], { seed: null }));
    expect(out).not.toContain('seed:');
    expect(out).toContain("await human.click('Sign in');");
  });

  it('maps mouse actions with string targets verbatim', () => {
    const out = generateHumanJS(
      timeline([
        ev('click', { target: 'Sign in' }),
        ev('rightClick', { target: '#menu' }),
        ev('hover', { target: '.tooltip' }),
        ev('move', { target: 'nav' }),
      ]),
    );
    expect(out).toContain("await human.click('Sign in');");
    expect(out).toContain("await human.rightClick('#menu');");
    expect(out).toContain("await human.hover('.tooltip');");
    expect(out).toContain("await human.move('nav');");
  });

  it('maps single-target element actions (check / clear / selectText)', () => {
    const out = generateHumanJS(
      timeline([
        ev('check', { target: '#agree' }),
        ev('clear', { target: '#name' }),
        ev('selectText', { target: 'h1' }),
      ]),
    );
    expect(out).toContain("await human.check('#agree');");
    expect(out).toContain("await human.clear('#name');");
    expect(out).toContain("await human.selectText('h1');");
  });

  it('renders a partial selectText with its captured substring', () => {
    const out = generateHumanJS(timeline([ev('selectText', { target: 'p', text: 'es una' })]));
    expect(out).toContain("await human.selectText('p', { text: 'es una' });");
  });

  it('emits raw points as coordinate objects with a flag comment', () => {
    const out = generateHumanJS(timeline([ev('move', { target: 'point(120, 340)' })]));
    expect(out).toContain('await human.move({ x: 120, y: 340 });');
    expect(out).toContain('raw coordinate');
  });

  it('includes captured input values and placeholders when absent', () => {
    const out = generateHumanJS(
      timeline([
        ev('type', { target: 'Email', length: 5 }, { inputValue: 'hello' }),
        ev('paste', { target: 'Notes', length: 3 }, { inputValue: 'abc' }),
        ev('type', { target: 'Password', length: 8 }), // masked → no inputValue
      ]),
    );
    expect(out).toContain("await human.type('Email', 'hello');");
    expect(out).toContain("await human.paste('Notes', 'abc');");
    expect(out).toContain("await human.type('Password', '');");
    expect(out).toContain('input not captured');
  });

  it('escapes quotes and newlines in values', () => {
    const out = generateHumanJS(
      timeline([ev('type', { target: "it's" }, { inputValue: "a'b\nc" })]),
    );
    expect(out).toContain("await human.type('it\\'s', 'a\\'b\\nc');");
  });

  it('maps drag, press, scroll variants, read, sleep, and nav', () => {
    const out = generateHumanJS(
      timeline([
        ev('drag', { from: 'a', to: 'b' }),
        ev('press', { key: 'Mod+S' }),
        ev('scroll', { target: 'natural' }),
        ev('scroll', { target: 'by:300' }),
        ev('scroll', { target: 'to:0' }),
        ev('scroll', { target: '#section' }),
        ev('read', { target: 'article' }),
        ev('sleep', { ms: 800 }),
        ev('reload'),
        ev('goBack'),
        ev('goForward'),
      ]),
    );
    expect(out).toContain("await human.drag('a', 'b');");
    expect(out).toContain("await human.press('Mod+S');");
    expect(out).toContain("await human.scroll('natural');");
    expect(out).toContain('await human.scroll({ by: 300 });');
    expect(out).toContain('await human.scroll({ to: 0 });');
    expect(out).toContain("await human.scroll('#section');");
    expect(out).toContain("await human.read('article');");
    expect(out).toContain('await sleep(800);');
    expect(out).toContain('await human.reload();');
    expect(out).toContain('await human.goBack();');
    expect(out).toContain('await human.goForward();');
  });

  it('imports sleep only when a sleep action is present', () => {
    const without = generateHumanJS(timeline([ev('click', { target: 'a' })]));
    expect(without).toContain("import { chromium, createHuman } from '@humanjs/playwright';");
    const withSleep = generateHumanJS(timeline([ev('sleep', { ms: 100 })]));
    expect(withSleep).toContain(
      "import { chromium, createHuman, sleep } from '@humanjs/playwright';",
    );
  });

  it('notes word-count and text reads instead of emitting broken selectors', () => {
    const out = generateHumanJS(
      timeline([ev('read', { target: '12 words' }), ev('read', { target: 'text:40 chars' })]),
    );
    expect(out).toContain('// human.read(...) — 12 words; original target not captured');
    expect(out).toContain('// human.read(...) — text:40 chars; original target not captured');
  });

  it('never emits assertions (it is a replay script, not a test)', () => {
    const out = generateHumanJS(
      timeline([
        ev('type', { target: '#email' }, { inputValue: 'a@b.com' }),
        ev('read', { target: '.passage' }),
      ]),
    );
    expect(out).not.toContain('expect(');
    expect(out).toContain("await human.type('#email', 'a@b.com');");
    expect(out).toContain("await human.read('.passage');");
  });

  it('drops explicit assert events from the standalone script', () => {
    const out = generateHumanJS(
      timeline([
        ev('click', { target: '#go' }),
        ev('assert', { kind: 'visible', target: '.banner' }),
      ]),
    );
    expect(out).not.toContain('expect(');
    expect(out).not.toContain('.banner');
    expect(out).toContain("await human.click('#go');");
  });
});

describe('generateHumanJS with { flow: true }', () => {
  const flow = (events: TimelineEvent[], overrides: Partial<Timeline> = {}): string =>
    generateHumanJS(timeline(events, { seed: null, ...overrides }), { flow: true });

  it('exports the actions, and takes the browser and the human as given', () => {
    expect(flow([ev('goto', { url: 'https://example.com' }), ev('sleep', { ms: 400 })])).toBe(
      `// A flow for \`npx @humanjs/cli run\`.
import type { Human } from '@humanjs/playwright';

export default async (human: Human) => {
  await human.goto('https://example.com');
  await human.sleep(400);
};
`,
    );
  });

  it('says which flags it was recorded with, on one line whatever they are', () => {
    const settings = { personality: 'fast', speed: 'instant', seed: 'a "b"\nc' } as const;
    expect(flow([], settings).split('\n').slice(0, 2)).toEqual([
      '// A flow for `npx @humanjs/cli run`, recorded with --personality fast --speed instant --seed "a \\"b\\"\\nc".',
      "import type { Human } from '@humanjs/playwright';",
    ]);
    const twoLines = { personality: 'fast\nprocess.exit()' } as unknown as Partial<Timeline>;
    expect(flow([], twoLines).split('\n')[1]).toMatch(/^import type/);
  });
});

describe('generatePlaywrightTest', () => {
  it('emits a spec using the @humanjs/playwright/test fixture (no createHuman boilerplate)', () => {
    const out = generatePlaywrightTest(timeline([ev('click', { target: 'Buy now' })]));
    expect(out).toContain("import { test } from '@humanjs/playwright/test';");
    expect(out).not.toContain('createHuman');
    expect(out).toContain('test.use({ humanOptions: {');
    expect(out).toContain("test('recorded session', async ({ human }) => {");
    expect(out).toContain("await human.click('Buy now');");
    expect(out).toContain('});');
  });

  it('drops timing sleeps by default (a test should not replay human pauses)', () => {
    const out = generatePlaywrightTest(
      timeline([ev('sleep', { ms: 800 }), ev('click', { target: '#go' })]),
    );
    expect(out).not.toContain('await sleep(');
    expect(out).not.toContain("import { sleep } from '@humanjs/playwright';");
    expect(out).toContain("await human.click('#go');");
  });

  it('keeps sleeps and imports sleep when keepSleeps is set', () => {
    const out = generatePlaywrightTest(
      timeline([ev('sleep', { ms: 800 }), ev('click', { target: '#go' })]),
      { keepSleeps: true },
    );
    expect(out).toContain('await sleep(800);');
    expect(out).toContain("import { sleep } from '@humanjs/playwright';");
    expect(out).toContain("import { test } from '@humanjs/playwright/test';");
  });

  it('runs instant in CI / recorded speed locally', () => {
    const out = generatePlaywrightTest(timeline([ev('click', { target: '#go' })]));
    expect(out).toContain("speed: process.env.CI ? 'instant' : 'human',");
  });

  it('uses the recording name as the test title, overridable via options', () => {
    const named = generatePlaywrightTest(
      timeline([ev('click', { target: '#go' })], { name: 'checkout flow' }),
    );
    expect(named).toContain("test('checkout flow', async ({ human }) => {");
    const overridden = generatePlaywrightTest(
      timeline([ev('click', { target: '#go' })], { name: 'checkout flow' }),
      { title: 'override' },
    );
    expect(overridden).toContain("test('override', async ({ human }) => {");
  });

  it('derives toBeVisible from reads and toHaveValue from captured inputs', () => {
    const out = generatePlaywrightTest(
      timeline([
        ev('type', { target: '#email' }, { inputValue: 'a@b.com', fieldValue: 'a@b.com' }),
        ev('read', { target: '.passage' }),
      ]),
    );
    expect(out).toContain("import { expect, test } from '@humanjs/playwright/test';");
    expect(out).toContain("test('recorded session', async ({ human, page }) => {");
    expect(out).toContain("await human.type('#email', 'a@b.com');");
    expect(out).toContain("await expect(page.locator('#email')).toHaveValue('a@b.com');");
    expect(out).toContain("await human.read('.passage');");
    expect(out).toContain("await expect(page.locator('.passage')).toBeVisible();");
    expect(out).toContain('TODO: add assertions');
  });

  it('asserts what the field held, never the text that was typed', () => {
    const out = generatePlaywrightTest(
      timeline([
        ev('type', { target: '#phone' }, { inputValue: '5551234', fieldValue: '(555) 1234' }),
        ev('type', { target: '#rich' }, { inputValue: 'bold' }),
      ]),
    );
    expect(out).toContain("await human.type('#phone', '5551234');");
    expect(out).toContain("await expect(page.locator('#phone')).toHaveValue('(555) 1234');");
    // Nothing is known about what this one held, so nothing is claimed.
    expect(out).toContain("await human.type('#rich', 'bold');");
    expect(out).not.toContain("page.locator('#rich')");
  });

  it('omits the expect import (and notes it in the TODO) when nothing is assertable', () => {
    const out = generatePlaywrightTest(timeline([ev('click', { target: 'Buy now' })]));
    expect(out).toContain("import { test } from '@humanjs/playwright/test';");
    expect(out).not.toContain('import { expect, test }');
    expect(out).toContain('TODO: assert the outcome — add `page` to the test args');
  });

  it('does not assert password inputs (no captured value)', () => {
    const out = generatePlaywrightTest(timeline([ev('type', { target: '#pw', length: 8 })]));
    expect(out).toContain("await human.type('#pw', '');");
    expect(out).not.toContain('toHaveValue');
  });

  it('groups actions into test.step blocks per navigation when steps is set', () => {
    const out = generatePlaywrightTest(
      timeline([
        ev('goto', { url: 'https://example.com/login' }),
        ev('click', { target: '#submit' }),
        ev('goto', { url: 'https://example.com/dashboard' }),
        ev('read', { target: '.welcome' }),
      ]),
      { steps: true },
    );
    expect(out).toContain("await test.step('go to https://example.com/login', async () => {");
    expect(out).toContain("await test.step('go to https://example.com/dashboard', async () => {");
    // actions are indented one level deeper inside a step (4 spaces)
    expect(out).toContain("    await human.click('#submit');");
  });

  it('relativizes gotos under a shared origin with baseUrl', () => {
    const out = generatePlaywrightTest(
      timeline([
        ev('goto', { url: 'https://app.example.com/login' }),
        ev('goto', { url: 'https://app.example.com/dashboard' }),
      ]),
      { baseUrl: true },
    );
    expect(out).toContain("await human.goto('/login');");
    expect(out).toContain("await human.goto('/dashboard');");
    expect(out).toContain("// Set use.baseURL = 'https://app.example.com'");
  });

  it('renders explicit assert events (visible / text / url)', () => {
    const out = generatePlaywrightTest(
      timeline([
        ev('assert', { kind: 'visible', target: '.banner' }),
        ev('assert', { kind: 'text', target: 'h1', value: 'Welcome' }),
        ev('assert', { kind: 'url', value: '/dashboard' }),
      ]),
    );
    expect(out).toContain("import { expect, test } from '@humanjs/playwright/test';");
    expect(out).toContain("test('recorded session', async ({ human, page }) => {");
    expect(out).toContain("await expect(page.locator('.banner')).toBeVisible();");
    expect(out).toContain("await expect(page.locator('h1')).toHaveText('Welcome');");
    expect(out).toContain("await expect(page).toHaveURL('/dashboard');");
  });

  it('cuts the origin only where a path begins', () => {
    const out = generatePlaywrightTest(
      timeline([
        ev('goto', { url: 'https://app.example.com?tab=1' }),
        ev('goto', { url: 'https://app.example.com:443/login' }),
      ]),
      { baseUrl: true },
    );
    expect(out).toContain("await human.goto('?tab=1');");
    expect(out).toContain("await human.goto('https://app.example.com:443/login');");
  });

  it('keeps the address of a file, which has no origin to share', () => {
    const events = [ev('goto', { url: 'file:///tmp/a.html' })];
    const out = generatePlaywrightTest(timeline(events), { baseUrl: true });
    expect(out).toContain("human.goto('file:///tmp/a.html')");
    expect(out).not.toContain('baseURL');
  });

  it('keeps absolute gotos when origins differ even with baseUrl', () => {
    const out = generatePlaywrightTest(
      timeline([
        ev('goto', { url: 'https://a.example.com/x' }),
        ev('goto', { url: 'https://b.example.com/y' }),
      ]),
      { baseUrl: true },
    );
    expect(out).toContain("await human.goto('https://a.example.com/x');");
    expect(out).toContain("await human.goto('https://b.example.com/y');");
    expect(out).not.toContain('use.baseURL');
  });
});

describe('what a recording knew', () => {
  const both = (events: TimelineEvent[], overrides?: Partial<Timeline>): string[] =>
    [generateHumanJS, generatePlaywrightTest].map((generate) =>
      generate(timeline(events, overrides)),
    );

  it('keeps the options of a scroll and a read', () => {
    for (const out of both([
      ev('scroll', { target: 'end', within: '#chat', axis: 'x', withPauses: false }),
      ev('scroll', { target: '#card', block: 'center' }),
      ev('scroll', { target: 'by:-1e-7' }),
      ev('scroll', { target: 'to:Infinity' }),
      ev('read', { target: 'pre', kind: 'code', scrollIntoView: true }),
    ])) {
      expect(out).toContain(
        "await human.scroll('end', { within: '#chat', axis: 'x', withPauses: false });",
      );
      expect(out).toContain("await human.scroll('#card', { block: 'center' });");
      expect(out).toContain('await human.scroll({ by: -1e-7 });');
      expect(out).toContain('await human.scroll({ to: Infinity });');
      expect(out).toContain("await human.read('pre', { kind: 'code', scrollIntoView: true });");
    }
  });

  it('keeps a numeric seed a number: 42 and "42" are different sessions', () => {
    for (const out of both([], { seed: 42 })) expect(out).toContain('seed: 42,');
    for (const out of both([], { seed: '42' })) expect(out).toContain("seed: '42',");
  });

  it('writes a personality that is not a preset as what it changes', () => {
    const personalityProfile = resolvePersonality({
      extends: 'fast',
      name: 'grandma',
      typing: { typoProbability: 0.25 },
    });
    const [script = ''] = both([], { personality: 'grandma', personalityProfile });
    expect(script).toContain("personality: { extends: 'careful', name: 'grandma',");

    // Whatever the shortest form is, it has to resolve to the original.
    const tuned = resolvePersonality({ extends: 'careful', typing: { typoProbability: 0.25 } });
    const [short = ''] = both([], { personality: 'careful', personalityProfile: tuned });
    expect(short).toContain(
      "personality: { extends: 'careful', typing: { typoProbability: 0.25 } },",
    );
    for (const profile of [personalityProfile, tuned, blend('careful', 'distracted', 0.3)]) {
      expect(resolvePersonality(asExtension(profile))).toEqual(profile);
    }
  });

  it('says so when only the name of a personality is left', () => {
    for (const out of both([], { personality: 'careful+fast@0.50' })) {
      expect(out).toContain('// Recorded as "careful+fast@0.50", whose settings are not in the');
      expect(out).toContain("personality: 'careful',");
    }
  });

  it('leaves out a step that failed while recording, and shows which', () => {
    const failed = ev('click', { target: '#cookies' }, { error: 'Timeout 500ms exceeded' });
    for (const out of both([failed, ev('click', { target: '#go' })])) {
      expect(out).toContain(
        "// left out, it failed when it was recorded: await human.click('#cookies');",
      );
      expect(out).not.toMatch(/^\s*await human\.click\('#cookies'\)/m);
      expect(out).toContain("  await human.click('#go');");
    }
  });

  it('never writes the printed form of a Locator as code', () => {
    const target = "getByRole('button', { name: 'Go' })";
    for (const out of both([ev('click', { target, unresolved: ['target'] })])) {
      expect(out).toContain('// left out: click — no selector was recorded for its target');
      expect(out).not.toContain('await human.click(');
    }
  });

  it('asks for the path of an upload whose files are not known', () => {
    const upload = { target: '#f', files: ['a.png'], unresolved: ['files'] };
    for (const out of both([ev('upload', upload)])) {
      expect(out).toContain('// left out: upload — no path was recorded for its files (a.png)');
    }
  });

  it('opens the page at the size it was recorded at', () => {
    const [script, spec] = both([], { viewport: { width: 390, height: 844 } });
    expect(script).toContain('browser.newPage({ viewport: { width: 390, height: 844 } });');
    expect(spec).toContain('  viewport: { width: 390, height: 844 },\n  humanOptions: {');
    for (const out of both([])) expect(out).not.toContain('viewport');
  });

  it('takes whatever a JSON file can hold without breaking', () => {
    const odd = { toString: 1 };
    const events = [
      ev('click', { target: '#go', label: odd }),
      ev('goto', { url: odd }),
      ev('click', { target: '#go', unresolved: [odd] }),
      ev('click', { target: odd, unresolved: ['target'] }),
    ];
    for (const out of both(events)) expect(out).toContain('// {"toString":1}');
    const options = { steps: true, baseUrl: true };
    expect(() => generatePlaywrightTest(timeline(events), options)).not.toThrow();
  });

  it('leaves out a step with broken params instead of guessing at them', () => {
    for (const out of both([ev('click', { selector: '#go' }), ev('sleep', { ms: 'long' })])) {
      expect(out).toContain('// left out: click — params.target must be a string');
      expect(out).not.toContain('human.click(');
    }
  });

  it('casts a key outside the typed vocabulary, so the file compiles', () => {
    for (const out of both([ev('press', { key: 'Mod+Shift+P' })])) {
      expect(out).toContain("await human.press('Mod+Shift+P');");
      expect(out).not.toContain('KeyOrChord');
    }
    for (const out of both([ev('press', { key: 'BracketLeft' })])) {
      expect(out).toContain("await human.press('BracketLeft' as KeyOrChord);");
      expect(out).toMatch(/import \{.*type KeyOrChord.* \} from '@humanjs\/playwright';/);
    }
  });
});

describe('text from outside the script', () => {
  // Recorded strings come from the page, from a dashboard, or from a JSON file
  // someone else wrote. Whatever they hold, they must stay text: the generated
  // program has to have the same shape as one recorded from harmless input.
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is part of the hostile text
  const HOSTILE = 'a\'"`${b}*/\\\n\r\u2028\u2029\u0085stray()';

  /** The program's syntax tree with the text taken out, and proof it parses. */
  function shape(code: string): string {
    const { diagnostics = [] } = ts.transpileModule(code, {
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
    });
    expect(diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' '))).toEqual([]);
    const kinds: string[] = [];
    const visit = (node: ts.Node): void => {
      kinds.push(ts.SyntaxKind[node.kind]);
      node.forEachChild(visit);
    };
    visit(ts.createSourceFile('out.ts', code, ts.ScriptTarget.ESNext));
    return kinds.join(' ');
  }

  const FIELDS: readonly [string, (text: string) => TimelineEvent][] = [
    ['goto url', (t) => ev('goto', { url: t })],
    ['click target', (t) => ev('click', { target: t })],
    ['drag endpoints', (t) => ev('drag', { from: t, to: t })],
    ['typed value', (t) => ev('type', { target: '#a' }, { inputValue: t })],
    ['pasted value', (t) => ev('paste', { target: '#a' }, { inputValue: t })],
    ['field value', (t) => ev('type', { target: '#a' }, { inputValue: 'x', fieldValue: t })],
    ['secret name', (t) => ev('type', { target: '#a', secret: t })],
    ['selected text', (t) => ev('selectText', { target: '#a', text: t })],
    ['option values', (t) => ev('selectOption', { target: '#a', values: [t] })],
    ['option label', (t) => ev('selectOption', { target: '#a', values: { label: t } })],
    ['upload path', (t) => ev('upload', { target: '#a', files: [t] })],
    ['pressed key', (t) => ev('press', { key: t })],
    ['scroll target', (t) => ev('scroll', { target: t })],
    ['scroll container', (t) => ev('scroll', { target: 'end', within: t })],
    ['recorded error', (t) => ev('click', { target: t }, { error: t })],
    ['printed Locator', (t) => ev('click', { target: t, unresolved: ['target'] })],
    ['param of the wrong type', (t) => ev('click', { target: [t] })],
    ['read target', (t) => ev('read', { target: t })],
    ['assert text', (t) => ev('assert', { kind: 'text', target: t, value: t })],
    ['assert url', (t) => ev('assert', { kind: 'url', value: t })],
    ['step label', (t) => ev('click', { target: '#a', label: t })],
    ['unknown action type', (t) => ev(t)],
  ];

  for (const [name, build] of FIELDS) {
    it(`keeps a ${name} as text in both exports`, () => {
      for (const generate of [
        generateHumanJS,
        generatePlaywrightTest,
        (t: Timeline) => generatePlaywrightTest(t, { steps: true, baseUrl: true }),
      ]) {
        const harmless = generate(timeline([ev('click', { target: '#x' }), build('x')]));
        const hostile = generate(timeline([ev('click', { target: '#x' }), build(HOSTILE)]));
        expect(shape(hostile)).toBe(shape(harmless));
      }
    });
  }

  it('keeps the recording name, personality and seed as text', () => {
    const events = [ev('click', { target: '#x' })];
    const wild = { name: HOSTILE, personality: HOSTILE, seed: HOSTILE, speed: HOSTILE };
    const plain = { name: 'x', personality: 'x', seed: 'x', speed: 'x' };
    for (const generate of [generateHumanJS, generatePlaywrightTest]) {
      expect(shape(generate(timeline(events, wild)))).toBe(
        shape(generate(timeline(events, plain))),
      );
      const named = (name: string) => ({ ...blend('careful', 'fast', 0.5), name });
      expect(shape(generate(timeline(events, { personalityProfile: named(HOSTILE) })))).toBe(
        shape(generate(timeline(events, { personalityProfile: named('x') }))),
      );
    }
  });
});

describe('step labels', () => {
  it('become a comment above the step', () => {
    const out = generatePlaywrightTest(
      timeline([ev('click', { target: '#pay', label: 'Pay with the saved card' })]),
    );
    expect(out).toContain("  // Pay with the saved card\n  await human.click('#pay');");
  });

  it('name the test.step they open', () => {
    const out = generatePlaywrightTest(
      timeline([ev('click', { target: '#pay', label: 'Pay with the saved card' })]),
      { steps: true },
    );
    expect(out).toContain("await test.step('Pay with the saved card', async () => {");
  });

  it('add nothing when blank', () => {
    const plain = generateHumanJS(timeline([ev('click', { target: '#pay' })]));
    expect(generateHumanJS(timeline([ev('click', { target: '#pay', label: '  ' })]))).toBe(plain);
  });
});

describe('secrets', () => {
  const secret = ev('type', { target: '#pw', secret: 'APP_PASSWORD' }, { inputValue: 'hunter2' });

  it('are read from the environment, and the captured value is left out', () => {
    for (const generate of [generateHumanJS, generatePlaywrightTest]) {
      const out = generate(timeline([secret]));
      expect(out).toContain("await human.type('#pw', fromEnv('APP_PASSWORD'));");
      expect(out).toContain('function fromEnv(name: string): string {');
      expect(out).not.toContain('hunter2');
    }
  });

  it('get no value assertion, which would print the secret when it fails', () => {
    expect(generatePlaywrightTest(timeline([secret]))).not.toContain('toHaveValue');
  });

  it('bring no helper into a flow that has none', () => {
    const out = generatePlaywrightTest(
      timeline([ev('type', { target: '#a' }, { inputValue: 'b' })]),
    );
    expect(out).not.toContain('fromEnv');
  });
});
