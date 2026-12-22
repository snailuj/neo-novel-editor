// Rule: two changes to one note are both kept when they are in different places, and never
// guessed at when they are not: the answer is null, or a page that holds both changes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { merge } from '../../src/hoard/wiki/note-merge.ts';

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
