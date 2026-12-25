/**
 * Writes down the public API of each library package, and fails when it no
 * longer matches what is written.
 *
 *   pnpm check:api     compare; build first
 *   pnpm api:update    accept the current API, then commit the reports
 *
 * The reports are `packages/<name>/api/<entry>.api.md`. They exist to be read
 * in a diff: a removed export or a narrowed option is easy to miss in the
 * source, and hard to miss there.
 *
 * A package can be imported or required, and each way has declarations of its
 * own. Both have to say the same.
 *
 * tsdown already bundles each entry's declarations into one file that holds only
 * what its exports reach. The report is that file without comments, one name
 * per line and in alphabetical order, so that rewording a comment or moving
 * code between files changes nothing.
 */

import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
// TypeScript 7 is a native program without a JavaScript API. This package is the
// one its authors publish for tools that need it.
import ts from '@typescript/typescript6';
import { type Manifest, publicPackages, root } from './workspace.ts';

const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });

/** Which package each imported name comes from. */
function importedFrom(source: ts.SourceFile): Map<string, string> {
  const packages = new Map<string, string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const { name } of bindings.elements) {
      packages.set(name.text, statement.moduleSpecifier.getText());
    }
  }
  return packages;
}

/** One line per exported name: `name`, `name (local as declared)`, `name from 'package'`. */
function exportedNames(
  statement: ts.ExportDeclaration,
  packages: ReadonlyMap<string, string>,
): string[] {
  const from = statement.moduleSpecifier?.getText();
  const { exportClause } = statement;
  const suffix = (module: string | undefined) => (module ? ` from ${module}` : '');
  if (!exportClause) return [`*${suffix(from)}`];
  if (ts.isNamespaceExport(exportClause)) return [`* as ${exportClause.name.text}${suffix(from)}`];
  return exportClause.elements.map(({ name, propertyName }) => {
    const local = propertyName ?? name;
    const renamed =
      propertyName && propertyName.text !== name.text ? ` (${propertyName.text})` : '';
    return `${name.text}${renamed}${suffix(from ?? packages.get(local.text))}`;
  });
}

/** The names a statement imports are listed in order of use, which is not part of the API. */
function sortedImport(statement: ts.ImportDeclaration, text: string): string {
  const bindings = statement.importClause?.namedBindings;
  if (!bindings || !ts.isNamedImports(bindings)) return text;
  const names = [...new Set(bindings.elements.map((element) => element.getText()))].sort();
  return text.replace(/\{.*\}/s, `{ ${names.join(', ')} }`);
}

function declaredName(statement: ts.Statement): string {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.map(({ name }) => name.getText()).join();
  }
  return (statement as ts.DeclarationStatement).name?.getText() ?? '';
}

/**
 * Undoes two habits of the bundler that say nothing about the API: the second,
 * numbered name it gives a type the package both uses and re-exports
 * (`Locator as Locator$1`), and its double quotes.
 */
function normalized(declarations: string): string {
  return declarations
    .replace(/\b(\w+) as \1\$\d+\b/g, '$1')
    .replace(/\b(\w+)\$\d+\b/g, '$1')
    .replace(/\b(from |import\()"([^"\n]+)"/g, "$1'$2'");
}

function describe(title: string, declarations: string): string {
  const source = ts.createSourceFile(
    'api.d.ts',
    normalized(declarations),
    ts.ScriptTarget.Latest,
    true,
  );
  const packages = importedFrom(source);
  const exported: string[] = [];
  const imported: string[] = [];
  const declared: { name: string; text: string }[] = [];

  for (const statement of source.statements) {
    const text = printer.printNode(ts.EmitHint.Unspecified, statement, source);
    if (ts.isExportDeclaration(statement)) {
      exported.push(...exportedNames(statement, packages));
    } else if (ts.isImportDeclaration(statement)) {
      imported.push(sortedImport(statement, text));
    } else {
      // Exported where it is declared, or in a list at the end: same API.
      const name = declaredName(statement);
      if (/^export /.test(text)) exported.push(name);
      declared.push({ name, text: text.replace(/^export /, '') });
    }
  }

  // By code unit and not by locale, so that every machine agrees. The sort is
  // stable, which keeps the overloads of a function in their own order.
  const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [
    `# ${title}`,
    'Generated from the built declarations by `pnpm api:update`. Do not edit.',
    `## Exports\n\n${[...new Set(exported)]
      .sort(byName)
      .map((name) => `- \`${name}\``)
      .join('\n')}`,
    '## Declarations\n\nIncludes types that are not exported themselves and that an export mentions.',
    ['```ts', ...imported.sort(byName), ''].join('\n') +
      declared
        .sort((a, b) => byName(a.name, b.name))
        .map(({ text }) => `\n${text}`)
        .join('\n'),
  ]
    .join('\n\n')
    .concat('\n```\n');
}

interface EntryPoint {
  /** `.` is `index`, `./test` is `test`. */
  entry: string;
  /** The declarations somebody who imports the package gets. */
  types: string;
  /** The ones somebody who requires it gets. */
  requireTypes: string | undefined;
}

function entryPoints({ exports = {} }: Manifest): EntryPoint[] {
  type Conditions = Partial<Record<'import' | 'require', { types?: string }>>;
  return Object.entries(exports).flatMap(([subpath, target]) => {
    const { import: esm, require: cjs } = target as Conditions;
    const entry = subpath === '.' ? 'index' : subpath.slice(2);
    return esm?.types ? [{ entry, types: esm.types, requireTypes: cjs?.types }] : [];
  });
}

/** `./index.cjs` and `./index.js` are the same module, each in its own format. */
const asEsm = (declarations: string) =>
  declarations.replace(/(['"]\.\.?\/[^'"\n]*)\.cjs(?=['"])/g, '$1.js');

/** The first lines that differ, with enough around them to find the place. Empty if none do. */
function firstDifference(before: string, after: string): string {
  if (before === after) return '';
  const [old, current] = [before.split('\n'), after.split('\n')];
  const at = current.findIndex((line, index) => line !== old[index]);
  const start = at === -1 ? current.length : at;
  return [
    ...old.slice(start, start + 3).map((line) => `    - ${line}`),
    ...current.slice(start, start + 3).map((line) => `    + ${line}`),
  ].join('\n');
}

const update = process.argv.includes('--update');
const changed: string[] = [];
const uneven: string[] = [];
for (const { folder, manifest } of await publicPackages(root)) {
  for (const { entry, types, requireTypes } of entryPoints(manifest)) {
    const file = join(folder, 'api', `${entry}.api.md`);
    const title = entry === 'index' ? manifest.name : `${manifest.name}/${entry}`;
    const current = describe(title, await readFile(join(folder, types), 'utf8'));

    // One report speaks for both formats. A `require` consumer whose types are
    // a copy of the others, and not the same ones, cannot pass a class of one
    // entry to a function of another.
    if (requireTypes) {
      const required = asEsm(await readFile(join(folder, requireTypes), 'utf8'));
      const difference = firstDifference(current, describe(title, required));
      if (difference) uneven.push(`  ${title}\n${difference}`);
    }

    const written = existsSync(file) ? await readFile(file, 'utf8') : '';
    if (current === written) continue;

    changed.push(`  ${relative(root, file)}\n${firstDifference(written, current)}`);
    if (update) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, current);
    }
  }
}

if (changed.length === 0) {
  console.log('The public API matches its reports.');
} else if (update) {
  console.log(`Updated:\n${changed.join('\n')}`);
} else {
  console.error(
    `The public API no longer matches its report:\n${changed.join('\n')}\n\nIf that is intended, run \`pnpm api:update\` and commit the result.`,
  );
  process.exitCode = 1;
}

if (uneven.length > 0) {
  console.error(
    `Requiring gives other types than importing:\n${uneven.join('\n')}\n\nThe build has to emit the same declarations for both.`,
  );
  process.exitCode = 1;
}
