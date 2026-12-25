// Rule: nothing the server loads reaches for Electron. Every module reachable from the
// server's entry by relative imports is free of the electron package, dialogs, the utility
// process's parentPort and ELECTRON_RUN_AS_NODE.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../..', import.meta.url));
// Type-only imports load nothing at run time, so they are not followed.
const IMPORT = /(?:^|\n)\s*(?:import|export)\s(?!type\s)[^'"]*?from\s+'([^']+)'|import\(\s*'([^']+)'\s*\)/g;
const TIES = [/from\s+'electron'/, /require\('electron'\)/, /\bparentPort\b/, /ELECTRON_RUN_AS_NODE/, /\bdialog\./];

function reachable(entry: string): string[] {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(IMPORT)) {
      const spec = m[1] ?? m[2];
      if (spec.startsWith('.')) visit(path.resolve(path.dirname(file), spec));
    }
  };
  visit(entry);
  return [...seen];
}

test('no module the server loads ties it to Electron', () => {
  const files = reachable(path.join(root, 'server', 'main.ts'));
  assert.ok(files.some((f) => f.endsWith(path.join('src', 'hoard', 'pages', 'store.ts'))), 'the walk reached the page store, so it follows imports into src/hoard');
  const tied = files.flatMap((f) => TIES.filter((re) => re.test(readFileSync(f, 'utf8'))).map((re) => `${path.relative(root, f)}: ${re}`));
  assert.deepEqual(tied, []);
});
