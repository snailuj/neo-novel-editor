// Rule: two changes to one note are both kept when they are in different places, and never
// guessed at when they are not: the answer is null, or a page that holds both changes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { merge, holds } from '../../src/hoard/wiki/note-merge.ts';

const BASE = '<h1>Harbour</h1>\n<p>The wall is timber.</p>\n<ul>\n<li>Boats</li>\n<li>Ropes</li>\n</ul>\n';
const swap = (from: string, to: string) => {
  assert.ok(BASE.includes(from), from);
  return BASE.replace(from, to);
};

test('changes in different places are both kept, whichever came first', () => {
  const [mine, theirs] = [swap('timber', 'stone'), swap('Ropes', 'Nets')];
  const both = mine.replace('Ropes', 'Nets');
  assert.equal(merge(BASE, mine, theirs), both);
  assert.equal(merge(BASE, theirs, mine), both);
});

test('one side unchanged, or both alike, is the other side', () => {
  const mine = swap('timber', 'stone');
  assert.equal(merge(BASE, mine, BASE), mine);
  assert.equal(merge(BASE, BASE, mine), mine);
  assert.equal(merge(BASE, mine, mine), mine);
});

test('changes in the same place, or touching, are not guessed at', () => {
  assert.equal(merge(BASE, swap('timber', 'stone'), swap('timber', 'brick')), null);
  assert.equal(merge(BASE, swap('wall is', 'wall was'), swap('The wall is timber', 'Gone')), null);
  assert.equal(merge('<p>ab</p>', '<p>aXb</p>', '<p>aYb</p>'), null, 'two insertions at one point');
  assert.equal(merge('<p>ab</p>', '<p>Xb</p>', '<p>aYb</p>'), null, 'a deletion that ends where an insertion is');
});

// Sent-Words-Are-Looked-For: a save that was sent and never answered is known to have landed
//   when the file has what it changed, whatever else has changed in the file since; anything
//   less is not known, and never taken as landed.
const NOTE = '<body>\n<p>Alpha.</p>\n<p>Bravo.</p>\n<p>Charlie.</p>\n</body>\n';
const SENT = NOTE.replace('Bravo.', 'Bravo. Mine.');

test('a sent change is in a file that has it, whatever was changed elsewhere in it', () => {
  assert.equal(holds(NOTE, SENT, SENT), true);
  assert.equal(holds(NOTE, SENT, SENT.replace('Charlie.', 'Charlie. Theirs.')), true);
  assert.equal(holds(NOTE, SENT, SENT.replace('Alpha.', 'Alpha. Theirs.').replace('Charlie.', 'Theirs.')), true);
  // all on one line
  const flat = (html: string) => html.replaceAll('\n', '');
  assert.equal(holds(flat(NOTE), flat(SENT), flat(SENT).replace('Charlie.', 'Charlie. Theirs.')), true);
  // words taken out, and a paragraph taken out
  assert.equal(holds(SENT, NOTE, NOTE.replace('Alpha.', 'Theirs.').replace('Charlie.', 'Theirs.')), true);
  assert.equal(holds(NOTE, NOTE.replace('<p>Bravo.</p>\n', ''), NOTE.replace('<p>Bravo.</p>\n', '').replace('Alpha.', 'Theirs.')), true);
});

test('a sent change the file does not have is not in it, whatever else was changed', () => {
  assert.equal(holds(NOTE, SENT, NOTE), false);
  assert.equal(holds(NOTE, SENT, NOTE.replace('Alpha.', 'Theirs.')), false);
  assert.equal(holds(NOTE, SENT, NOTE.replace('Charlie.', 'Theirs.')), false);
  assert.equal(holds(NOTE, SENT, NOTE.replace('Alpha.', 'Theirs.').replace('Charlie.', 'Theirs.')), false);
  assert.equal(holds(NOTE, SENT, SENT.replace('Mine.', 'Theirs.')), false);
  assert.equal(holds(NOTE, SENT, '<body>\n<p>Another note.</p>\n</body>\n'), false);
  // a paragraph taken out here is back, or was never taken out
  assert.equal(holds(NOTE, NOTE.replace('<p>Bravo.</p>\n', ''), NOTE.replace('Alpha.', 'Theirs.')), false);
  // a paragraph moved: every line is there either way
  assert.equal(holds(NOTE, NOTE.replace('<p>Alpha.</p>\n<p>Bravo.</p>', '<p>Bravo.</p>\n<p>Alpha.</p>'), NOTE.replace('Charlie.', 'Theirs.')), false);
  // a second paragraph the same as one there already
  const twice = NOTE.replace('<p>Bravo.</p>\n', '<p>Bravo.</p>\n<p>Bravo.</p>\n');
  assert.equal(holds(NOTE, twice, NOTE.replace('Alpha.', 'Theirs.')), false);
  assert.equal(holds(NOTE, twice, twice.replace('Alpha.', 'Theirs.')), true);
});
