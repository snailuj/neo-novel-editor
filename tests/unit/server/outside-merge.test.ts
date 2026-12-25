// Rule: a save with an id never writes over what another program put in the server's copy: the two
// are merged, or the save is asked for again and then merged, and neither side's words are lost or
// come twice.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import type { TreeOptions } from '../../../server/tree.ts';
import { captureLog, openTestTree, refused, tempHoard, type Hoard } from './hoard.ts';

const NEW = { ifNoneMatch: '*' } as const;
const CH = 'book-b1/chapters/c1.html';
const MARKS = '.neo/book-b1/chapters/c1.json';
const base = '<p>One.</p><p>Two.</p><p>Three.</p><p>Four.</p>';
const outside = base.replace('One', 'One, by hand');
const mine = base.replace('Four', 'Four, on the device');
const both = outside.replace('Four', 'Four, on the device');
/** The device's own change to the paragraph the hand edit changed: it becomes a card. */
const clashing = base.replace('One', 'One, on the device');
const at = (h: Hoard, p: string) => path.join(h.repo, 'library', p);
const onDisk = (h: Hoard, p: string) => readFileSync(at(h, p), 'utf8');
const cards = (h: Hoard) => JSON.parse(onDisk(h, MARKS)).marks as { id: string }[];

async function chapter(t: Parameters<typeof tempHoard>[0], extra: Partial<TreeOptions> = {}) {
  const h = tempHoard(t);
  const { tree } = await openTestTree(h, captureLog(), extra);
  t.after(() => tree.close());
  const v0 = (await tree.put(CH, Buffer.from(base), NEW)).version;
  return { h, tree, v0 };
}

test('a save with an id over an edit the tree has not heard of is merged with it, and sent again it changes nothing', async (t) => {
  const { h, tree, v0 } = await chapter(t);
  writeFileSync(at(h, CH), outside);
  assert.equal(tree.version(CH), v0, 'the baseline: the tree has not heard of the edit');
  const save = () => tree.put(CH, Buffer.from(mine), { ifMatch: v0, saveId: 'a', device: 'one' });
  const first = await save();
  assert.deepEqual([first.merged, onDisk(h, CH)], [true, both]);
  assert.equal((await save()).version, first.version);

  // the same when the edit came after the save was in, and its answer was lost
  const later = both.replace('Two', 'Two, by hand');
  writeFileSync(at(h, CH), later);
  const again = await save();
  assert.deepEqual([again.merged, again.version, onDisk(h, CH)], [true, tree.version(CH), later]);
});

test('a hand edit of the paragraph the save changed stays on the page, and the save\'s paragraph goes on a card', async (t) => {
  const { h, tree, v0 } = await chapter(t);
  writeFileSync(at(h, CH), outside);
  await tree.put(CH, Buffer.from(clashing), { ifMatch: v0, saveId: 'a', device: 'one' });
  assert.equal(onDisk(h, CH), outside);
  assert.equal(cards(h).length, 1);
  assert.match(onDisk(h, MARKS), /One, on the device/);
});

test('a page changed by another program while the merge is worked out is not written over: the save is asked for again, and then merged', async (t) => {
  const armed = { reads: -1, then: () => {} };
  const { h, tree, v0 } = await chapter(t, {
    readFile: async (file) => {
      const bytes = await readFile(file);
      // the first read of the chapter is the look for outside edits; the second is the merge's own
      if (file.endsWith('c1.html') && armed.reads > 0 && (armed.reads -= 1) === 0) armed.then();
      return bytes;
    },
  });
  await tree.put(CH, Buffer.from(base.replace('Two', 'Two, elsewhere')), { ifMatch: v0 });
  const late = base.replace('Two', 'Two, elsewhere').replace('One', 'One, by hand');
  Object.assign(armed, { reads: 2, then: () => writeFileSync(at(h, CH), late) });
  const save = () => tree.put(CH, Buffer.from(clashing), { ifMatch: v0, saveId: 'a', device: 'one' });
  await refused(save(), 'busy', 503);
  assert.equal(armed.reads, 0, 'the edit came during the merge');
  assert.equal(onDisk(h, CH), late);
  await save();
  assert.deepEqual([onDisk(h, CH), cards(h).length], [late, 1]);
});

test('a program that holds the page and saves it as the merged page is put in place keeps its words, and the save sent again makes no second card', async (t) => {
  const hold = { busy: 0, during: () => {} };
  const { h, tree, v0 } = await chapter(t, {
    rename: async (from, to) => {
      if (to.endsWith('c1.html') && hold.busy > 0) { hold.busy -= 1; hold.during(); throw Object.assign(new Error('locked'), { code: 'EBUSY' }); }
      renameSync(from, to);
    },
  });
  const theirs = base.replace('One', 'One, elsewhere');
  await tree.put(CH, Buffer.from(theirs), { ifMatch: v0 });
  const sent = clashing.replace('Four', 'Four, on the device');
  const save = () => tree.put(CH, Buffer.from(sent), { ifMatch: v0, saveId: 'a', device: 'one' });
  Object.assign(hold, { busy: 1, during: () => writeFileSync(at(h, CH), theirs.replace('Two', 'Two, by hand')) });
  await refused(save(), 'busy', 503);
  assert.deepEqual([hold.busy, cards(h).length], [0, 1], 'the lock was met after the card was written');
  assert.equal(onDisk(h, CH), theirs.replace('Two', 'Two, by hand'));
  await save();
  assert.equal(onDisk(h, CH), theirs.replace('Two', 'Two, by hand').replace('Four', 'Four, on the device'));
  assert.equal(cards(h).length, 1);

  // The twin: a program that only holds the page costs the save nothing.
  Object.assign(hold, { busy: 1, during: () => {} });
  const now = tree.version(CH)!;
  await tree.put(CH, Buffer.from(onDisk(h, CH).replace('Three', 'Three, on')), { ifMatch: now, saveId: 'b', device: 'one' });
  assert.deepEqual([hold.busy, /Three, on/.test(onDisk(h, CH))], [0, true]);
});

test('a page changed by another program after the card was written, and before the merged page is put in place, is not written over', async (t) => {
  const armed = { on: false };
  const theirs = base.replace('One', 'One, elsewhere');
  const { h, tree, v0 } = await chapter(t, {
    rename: async (from, to) => {
      renameSync(from, to);
      if (armed.on && to.endsWith('c1.json')) { armed.on = false; writeFileSync(at(h, CH), theirs.replace('Two', 'Two, by hand')); }
    },
  });
  await tree.put(CH, Buffer.from(theirs), { ifMatch: v0 });
  armed.on = true;
  const save = () => tree.put(CH, Buffer.from(clashing.replace('Four', 'Four, on the device')), { ifMatch: v0, saveId: 'a', device: 'one' });
  await refused(save(), 'busy', 503);
  assert.deepEqual([armed.on, cards(h).length, onDisk(h, CH)], [false, 1, theirs.replace('Two', 'Two, by hand')]);
  await save();
  assert.deepEqual([cards(h).length, onDisk(h, CH)], [1, theirs.replace('Two', 'Two, by hand').replace('Four', 'Four, on the device')]);
});

test('cards another program added to the marks file are still there when a clash adds its own', async (t) => {
  const { h, tree, v0 } = await chapter(t);
  await tree.put(CH, Buffer.from(outside), { ifMatch: v0 });
  await tree.put(CH, Buffer.from(clashing), { ifMatch: v0, saveId: 'a', device: 'one' });
  const marks = JSON.parse(onDisk(h, MARKS));
  marks.marks.push({ ...marks.marks[0], id: 's-by-hand' });
  writeFileSync(at(h, MARKS), JSON.stringify(marks));
  await tree.put(CH, Buffer.from(base.replace('One', 'One, on another')), { ifMatch: v0, saveId: 'b', device: 'two' });
  assert.deepEqual([cards(h).length, cards(h).some((m) => m.id === 's-by-hand')], [3, true]);
});

test('a marks file another program made, which the tree has not heard of, is added to and not replaced', async (t) => {
  const one = await chapter(t);
  await one.tree.put(CH, Buffer.from(outside), { ifMatch: one.v0 });
  await one.tree.put(CH, Buffer.from(clashing), { ifMatch: one.v0, saveId: 'a', device: 'one' });
  const { h, tree, v0 } = await chapter(t);
  await tree.put(CH, Buffer.from(outside), { ifMatch: v0 });
  mkdirSync(path.dirname(at(h, MARKS)), { recursive: true });
  writeFileSync(at(h, MARKS), onDisk(one.h, MARKS));
  await tree.put(CH, Buffer.from(base.replace('One', 'One, on another')), { ifMatch: v0, saveId: 'b', device: 'two' });
  assert.equal(cards(h).length, 2);
});
