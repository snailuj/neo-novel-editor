// Rule: a link's line says the same thing wherever it is drawn: in a note, on one of NEO's own
// pages and in the book, one that leads to no page yet has the same line, and no other link has it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (file: string) => readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8');
/** The style of the line that the rule beginning `selector` draws. */
const lineOf = (css: string, selector: string) => {
  const from = css.indexOf(selector);
  assert.notEqual(from, -1, selector);
  return /underline(?: (solid|dotted|dashed))?/.exec(css.slice(from, css.indexOf('}', from)))?.[1] ?? 'solid';
};

test('a link to no page yet has one line in a note, on a page and in the book, which is no other link\'s', () => {
  const note = read('note-editor/theme.ts');
  const page = read('hoard/style.css');
  const missing = [lineOf(note, '".hne-link-missing":'), lineOf(page, '\n.hoard-wiki-missing {'), lineOf(page, '\n::highlight(plugin-hoard-wiki-missing) {')];
  assert.equal(new Set(missing).size, 1, `${missing}`);
  const others = [lineOf(note, '".hne-link":'), lineOf(note, '".hne-link-started":'), lineOf(page, '\n.hoard-wiki-link {'), lineOf(page, '\n::highlight(plugin-hoard-wiki-link) {')];
  assert.deepEqual(others, ['solid', 'dotted', 'solid', 'solid']);
  assert.ok(!others.includes(missing[0]!), missing[0]);
});
