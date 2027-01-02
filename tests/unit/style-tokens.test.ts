// Rule: every custom property the plugin's styles read with nothing to fall back on is one that NEO's
// styles, the plugin's, or the plugin's own code set. One that is not gives up its whole line, in silence.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.resolve(import.meta.dirname, '../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const code = readdirSync(path.join(root, 'src/hoard'), { recursive: true, encoding: 'utf8' }).filter((name) => /\.ts$/.test(name)).map((name) => read(`src/hoard/${name}`)).join('\n');
const style = read('src/hoard/style.css');

const unset = (css: string) => {
  const sets = `${read('styles.css')}\n${style}`;
  const isSet = (name: string) => new RegExp(`(?:^|[\\s{;])${name}\\s*:`).test(sets) || code.includes(`'${name}'`);
  return [...new Set([...css.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]!))].filter((name) => !isSet(name));
};

test('no style of the plugin reads a property that nothing sets', () => {
  assert.ok(style.includes('var(--ink)'));
  assert.deepEqual(unset(style), []);
  assert.deepEqual(unset('p { color: var(--ink); font-family: var(--no-such-letters); }'), ['--no-such-letters']);
});
