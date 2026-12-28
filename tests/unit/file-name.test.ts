// Rules, for the file a note is given by the name a [[link]] asks for:
// - Any-Name-Finds-A-File: whatever the name holds, the file's is one that a disk, the server and
//   the store of pages all take, and that a [[link]] can reach; a name with no letter for one has none;
// - Kept-As-It-Is: a name that a file can hold is the file's name, letter for letter.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPath } from '../../server/paths.ts';
import { linkedName, namesFile } from '../../src/hoard/pages/file-name.ts';
import { checkTitle, parseId } from '../../src/hoard/pages/identity.ts';
import { key } from '../../src/librarian/links.ts';

test('whatever a link asks for, the name made of it is taken by the disk, the server and the store, and a [[link]] reaches it', () => {
  const awkward = ['con', 'nul.txt', 'com1. tolls', 'about ~5 eggs', '.git', '..', ' . ', 'end.', 'e?\u0301', '\ud800lone', 'a[b', 'x^y', 'b`c`', '#1', 'a\tb', 'q'.repeat(300), '\u{1f34e}'.repeat(200), `${'d'.repeat(59)}. ${'d'.repeat(240)}`];
  const alphabet = [...'aZ 9.~\\:*?"<>|[]#^`-_\t\u0301\u00a0\u200d\u202e\u{1f34e}\ud800\udc00\u0000', 'con', 'git', '~1'];
  let seed = 11;
  const next = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let i = 0; i < 4000; i++) awkward.push(Array.from({ length: 1 + next(90) }, () => alphabet[next(alphabet.length)]).join(''));
  let [none, same, changed] = [0, 0, 0];
  for (const asked of awkward) {
    const name = linkedName(asked);
    if (!name) { none++; continue; }
    if (name === asked) same++; else changed++;
    for (const id of [`inbox/${name}.html`, `inbox/${name} 99.html`]) {
      assert.equal(checkPath(id), id, JSON.stringify(asked));
      assert.equal(checkTitle(parseId(id).path), id.slice('inbox/'.length, -'.html'.length), JSON.stringify(asked));
      assert.ok(Buffer.byteLength(id) <= 255 + 'inbox/'.length, JSON.stringify(asked));
    }
    assert.equal(linkedName(name), name, 'made once, it stays');
  }
  assert.ok(none > 5 && same > 5 && changed > 1000, JSON.stringify({ none, same, changed }));
});

test('a name a file can hold is the file\'s name letter for letter, and one with no letter for a file has none', () => {
  for (const name of ['Night Ferry', 'Novin\u2019a, the Fair (Tollen)', 'caf\u00e9 & quay', 'v1.2', `${'long '.repeat(30)}name`]) assert.equal(linkedName(name), name);
  assert.equal(linkedName('Who holds the lamp?'), 'Who holds the lamp');
  assert.equal(linkedName('Tolls: what / if?'), 'Tolls what if');
  for (const name of ['???', '...', '', '[#]']) assert.equal(linkedName(name), '', JSON.stringify(name));
  assert.notEqual(key(linkedName('Who holds the lamp?')), key('Who holds the lamp?'));
});

test('a name that ends as a picture, a PDF, a sound or a film does names a file', () => {
  for (const name of ['Harbour map.png', 'Survey.PDF', 'Memo.m4a', 'Clip.MP4']) assert.ok(namesFile(name), name);
  for (const name of ['Harbour map', 'Notes on mp4', 'v1.2', 'png']) assert.ok(!namesFile(name), name);
});
