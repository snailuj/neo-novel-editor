// Rule: the stamp of a table is the first of its SHA-256, the same in a window as in the
// librarian's own runs, whatever the text holds and however long it is.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { digestOf } from '../../../src/librarian/tables/stamp.ts';

const node = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 8);

test('a stamp is what Node makes of the same text, at every length around a block of the hash', () => {
  for (let n = 0; n <= 200; n++) assert.equal(digestOf('é'.repeat(n % 7) + 'x'.repeat(n)), node('é'.repeat(n % 7) + 'x'.repeat(n)), `${n} letters`);
  for (const text of ['Tide \u{1f30a} ебб', '<td>a</td>\r\n<td></td>', `${'<tr><td>row</td></tr>\n'.repeat(5000)}`]) assert.equal(digestOf(text), node(text));
});

test('nothing the window needs of the tables asks for Node', () => {
  for (const name of ['stamp', 'render', 'spec', 'read-table', 'placed', 'follow']) {
    const source = readFileSync(new URL(`../../../src/librarian/tables/${name}.ts`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /from 'node:/, name);
  }
});
