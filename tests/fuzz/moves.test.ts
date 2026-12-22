// The rule for blocks moved or copied on one device while another changed the same page, on
// hand-made pages.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { droppedMoves, type MoveCase } from './lib/moves.ts';

const page = (...blocks: string[]) => blocks.map((b) => `<p>${b}</p>`).join('');
const base = page('wA1b wA2c', 'wA3d', 'wA4e');
/** The last block moved to the front, while the other device added a word to it. */
const moved = (over: Partial<MoveCase> = {}): MoveCase => ({
  path: 'wiki/Harbour.html', base, offline: page('wA4e', 'wA1b wA2c', 'wA3d'), moved: [['wA4e']],
  other: page('wA1b wA2c', 'wA3d', 'wA4e wB5f'), merged: page('wA4e', 'wA1b wA2c', 'wA3d', 'wA4e wB5f'), proposed: [], keptAside: [], ...over,
});

test('a move on the merged page, proposed in a mark or kept aside is not dropped', () => {
  assert.deepEqual(droppedMoves(moved()), []);
  const unmoved = page('wA1b wA2c', 'wA3d', 'wA4e wB5f');
  assert.deepEqual(droppedMoves(moved({ merged: unmoved, proposed: ['wA4e'] })), []);
  assert.deepEqual(droppedMoves(moved({ merged: unmoved, keptAside: [moved().offline] })), []);
});

test('a move found nowhere is dropped, and each block it went past may carry it instead', () => {
  const unmoved = page('wA1b wA2c', 'wA3d', 'wA4e wB5f');
  assert.deepEqual(droppedMoves(moved({ merged: unmoved })), ['wA4e', 'wA4e'], 'once for each block it did not get before');
  assert.deepEqual(droppedMoves(moved({ merged: unmoved, keptAside: [base] })), ['wA4e', 'wA4e'], 'another version kept aside does not count');
  assert.deepEqual(droppedMoves(moved({ merged: unmoved, proposed: ['wA1b'] })), ['wA4e', 'wA4e'], 'half of a block passed is not that block');
  assert.deepEqual(droppedMoves(moved({ merged: unmoved, proposed: ['wA1b wA2c'] })), ['wA4e'], 'proposing the block it passed carries that pair');
  assert.deepEqual(droppedMoves(moved({ merged: page('wA1b wA2c', 'wA4e wB5f', 'wA3d') })), ['wA4e'], 'half way there is not there');
  assert.deepEqual(droppedMoves(moved({ merged: page('wA1b wA2c', 'wA3d') })), ['wA4e'], 'gone from the page');
});

test('a block the page no longer has asks nothing of a move past it', () => {
  assert.deepEqual(droppedMoves(moved({ merged: page('wA4e', 'wA3d') })), []);
});

test('a copy stands twice on the merged page, or once if the other device took the original out', () => {
  const copy = (over: Partial<MoveCase>) => moved({ offline: page('wA1b wA2c', 'wA3d', 'wA4e', 'wA3d'), moved: [['wA3d']], other: base, ...over });
  assert.deepEqual(droppedMoves(copy({ merged: page('wA1b wA2c', 'wA3d wB5f', 'wA4e', 'wA3d') })), []);
  assert.deepEqual(droppedMoves(copy({ merged: page('wA1b wA2c', 'wA3d wB5f', 'wA4e') })), ['wA3d']);
  assert.deepEqual(droppedMoves(copy({ merged: page('wA1b wA2c', 'wA3d wB5f', 'wA4e'), proposed: ['wA3d'] })), []);
  const cut = page('wA1b wA2c', 'wA4e');
  assert.deepEqual(droppedMoves(copy({ other: cut, merged: page('wA1b wA2c', 'wA4e', 'wA3d') })), []);
  assert.deepEqual(droppedMoves(copy({ other: cut, merged: cut })), ['wA3d']);
});

test('a moved block the other device took out asks nothing: delete wins over a move', () => {
  const cut = page('wA1b wA2c', 'wA3d');
  assert.deepEqual(droppedMoves(moved({ other: cut, merged: cut })), []);
  const part = page('wA1b wA2c', 'wA3d', 'wB5f');
  assert.deepEqual(droppedMoves(moved({ base: page('wA1b wA2c', 'wA3d', 'wA4e wB6g'), offline: page('wA4e wB6g', 'wA1b wA2c', 'wA3d'), moved: [['wA4e', 'wB6g']], other: page('wA1b wA2c', 'wA3d', 'wB6g'), merged: part })), ['wA4e wB6g'], 'taken out only when every word of it went');
});
