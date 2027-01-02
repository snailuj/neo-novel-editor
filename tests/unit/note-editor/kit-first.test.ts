// Rule: a test here loads kit.ts before anything else. CodeMirror looks at the browser once, as
// it loads. Loaded before the kit it sees node's, which on a Mac is a Mac: Ctrl is then no
// shortcut, and tests fail there that pass everywhere else.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

/** The first module a file loads, types aside. */
const firstLoaded = (source: string) => /^import (?!type\b)(?:[^'"]*? from )?['"]([^'"]+)['"]/m.exec(source)?.[1];

test('the note editor\'s tests load kit.ts first', () => {
  const files = readdirSync(import.meta.dirname).filter((name) => name.endsWith('.test.ts'));
  const users = files.map((name) => ({ name, source: readFileSync(`${import.meta.dirname}/${name}`, 'utf8') })).filter(({ source }) => /from '\.\/kit\.ts'/.test(source));
  assert.ok(users.length > 20, 'the tests are found');
  assert.deepEqual(users.filter(({ source }) => firstLoaded(source) !== './kit.ts').map(({ name }) => name), []);
});
