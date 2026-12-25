import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { careful, distracted, fast, type Personality, precise } from '@humanjs/core';
import ts from '@typescript/typescript6';
import { describe, expect, it } from 'vitest';

/**
 * The examples are what people copy, and what the skill teaches coding agents
 * to write. These checks keep them true to the library.
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');

const DOCUMENTS = [
  'README.md',
  'CLAUDE.md',
  'docs/DESIGN.md',
  'packages/skill/templates/skill-body.md',
  'packages/playwright/src/test/index.ts',
  ...readdirSync(join(ROOT, 'packages')).map((name) => `packages/${name}/README.md`),
];

/** Methods whose first argument is an element. */
const TARGETED =
  /\bhuman\.(?:click|rightClick|doubleClick|hover|move|drag|type|paste|clear|check|uncheck|selectOption|selectText|upload|read|scroll)\(\s*(['"])((?:\\.|(?!\1).)*)\1/g;

/** `scroll` words that are positions, not elements. */
const POSITIONS = new Set(['natural', 'top', 'end']);

const TAGS =
  /^(?:a|article|aside|body|button|canvas|details|dialog|div|footer|form|h[1-6]|header|html|iframe|img|input|label|li|main|nav|ol|option|p|pre|code|blockquote|section|select|span|summary|svg|table|tbody|td|textarea|th|tr|ul|video|[a-z]+(?:-[a-z0-9]+)+)$/;

/**
 * Whether Playwright would look for something real: an engine prefix, a quoted
 * text selector, or CSS whose tag names exist. `'Sign in'` is none of those.
 */
function resolves(selector: string): boolean {
  if (/^(?:role|text|label|css|xpath|id|data-testid)=/.test(selector)) return true;
  if (/^(['"]).*\1$/.test(selector) || selector.startsWith('//')) return true;
  const plain = selector
    .replace(/\[[^\]]*\]|\((?:[^()]|\([^()]*\))*\)/g, '')
    .split(/[\s>+~,]+/)
    .filter(Boolean);
  return plain.every((part) => {
    const tag = part.split(/[#.:]/)[0] ?? '';
    return tag === '' || tag === '*' || TAGS.test(tag);
  });
}

describe('documented examples', () => {
  it('can tell a selector from a bare name', () => {
    for (const good of [
      '#email',
      '.a > .b',
      'button.checkout',
      'nav a:hover',
      'button:has-text("Sign in")',
      'input[name="email"]',
      'role=button[name="Buy now"]',
      'text=Welcome back',
      'my-element',
    ]) {
      expect(resolves(good), good).toBe(true);
    }
    for (const bare of ['Sign in', 'Email', 'Buy now', 'password', 'Remember me']) {
      expect(resolves(bare), bare).toBe(false);
    }
  });

  for (const path of DOCUMENTS) {
    it(`target something Playwright can find (${path})`, () => {
      const text = readFileSync(join(ROOT, path), 'utf8')
        // Where a document explains the mistake, it says so on the same line.
        .split('\n')
        .filter((line) => !/times out/.test(line))
        .join('\n');
      const bare = [...text.matchAll(TARGETED)]
        .map((match) => match[2] ?? '')
        .filter((selector) => !POSITIONS.has(selector) && !resolves(selector));
      expect(bare).toEqual([]);
    });
  }
});

describe('packages/playwright/README.md', () => {
  const readme = readFileSync(join(ROOT, 'packages/playwright/README.md'), 'utf8');
  const file = join(ROOT, 'packages/playwright/src/index.ts');
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ESNext);

  function membersOf(name: string): string[] {
    const declaration = source.statements.find(
      (node): node is ts.InterfaceDeclaration =>
        ts.isInterfaceDeclaration(node) && node.name.text === name,
    );
    if (!declaration) throw new Error(`${name} is not in ${relative(ROOT, file)}`);
    const names = declaration.members.map((member) => member.name?.getText(source) ?? '');
    return [...new Set(names)];
  }

  it('mentions every method of Human', () => {
    // The two properties echo what createHuman was given.
    const methods = membersOf('Human').filter((name) => name !== 'personality' && name !== 'speed');
    const missing = methods.filter(
      (name) => !new RegExp(`\`${name}\\b|human\\.${name}\\(`).test(readme),
    );
    expect(missing).toEqual([]);
  });

  it('mentions every option of createHuman', () => {
    const missing = membersOf('CreateHumanOptions').filter(
      (name) => !new RegExp(`\`${name}\\b|\\b${name}: `).test(readme),
    );
    expect(missing).toEqual([]);
  });
});

describe('packages/core/README.md', () => {
  const readme = readFileSync(join(ROOT, 'packages/core/README.md'), 'utf8');

  /** `{ speed: 1, 'mouse.curvature': 0.4, … }` */
  function settingsOf(personality: Personality): Record<string, number> {
    const { name: _, speed, ...facets } = personality;
    const settings: Record<string, number> = { speed };
    for (const [facet, profile] of Object.entries(facets)) {
      for (const [key, value] of Object.entries(profile)) settings[`${facet}.${key}`] = value;
    }
    return settings;
  }

  it('lists every setting with the value each preset gives it', () => {
    const rows = readme
      .split('\n')
      .map((line) => line.split('|').map((cell) => cell.trim()))
      .filter((cells) => cells.length === 8);
    const documented = [careful, fast, distracted, precise].map((preset) => {
      const column = rows[0]?.indexOf(`\`${preset.name}\``) ?? -1;
      return Object.fromEntries(
        rows.slice(2).map((cells) => [cells[1]?.replaceAll('`', ''), Number(cells[column])]),
      );
    });

    expect(documented).toEqual([careful, fast, distracted, precise].map(settingsOf));
  });
});
