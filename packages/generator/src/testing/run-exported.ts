import * as humanjs from '@humanjs/playwright';
import ts from '@typescript/typescript6';
import type { Page } from 'playwright';

/**
 * Run an exported script, as exported, on `page`: the browser it launches is a
 * stand-in that hands over this page, and it goes at `instant` speed.
 */
export async function runExported(script: string, page: Page): Promise<void> {
  const { outputText } = ts.transpileModule(script, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const entry = '\nmain();\n';
  if (!outputText.endsWith(entry)) throw new Error('the script no longer ends by calling main()');

  const stubs = {
    ...humanjs,
    chromium: { launch: async () => ({ newPage: async () => page, close: async () => {} }) },
    createHuman: (target: Page, options: humanjs.CreateHumanOptions) =>
      humanjs.createHuman(target, { ...options, speed: 'instant', cursor: false }),
  };
  const module = new Function(
    'require',
    'exports',
    `${outputText.slice(0, -entry.length)}\nreturn main();`,
  );
  await module(() => stubs, {});
}
