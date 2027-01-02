// Rule: the page column's history goes back and forward as a browser's does: a new page
// drops what was ahead, going back and forward moves along the trail without changing
// it, and the same page twice in a row is one stop.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PageHistory } from '../../src/hoard/wiki/history.ts';

test('back and forward move along the trail, and a new page drops what was ahead', () => {
  const h = new PageHistory();
  assert.equal(h.current, null);
  assert.deepEqual([h.canBack, h.canForward], [false, false]);
  h.visit('a');
  h.visit('b');
  h.visit('c');
  assert.equal(h.back(), 'b');
  assert.equal(h.back(), 'a');
  assert.equal(h.back(), null, 'nothing before the first page');
  assert.equal(h.current, 'a');
  assert.equal(h.forward(), 'b');
  h.visit('d');
  assert.equal(h.forward(), null, 'c was dropped');
  assert.equal(h.back(), 'b');
  assert.deepEqual([h.canBack, h.canForward], [true, true]);
});

test('the same page twice in a row is one stop', () => {
  const h = new PageHistory();
  h.visit('a');
  h.visit('a');
  assert.equal(h.canBack, false);
});

// Rule: after a page is renamed, every stop of the trail that named it names the new id,
// the place in the trail is kept, and two stops that now name one page side by side are one.
test('a rename moves every stop of the old id to the new id, in place', () => {
  const h = new PageHistory();
  h.visit('wiki/Old.html');
  h.visit('ch-1');
  h.visit('wiki/Old.html');
  h.visit('sources/Other.html');
  h.back();
  h.rename('wiki/Old.html', 'wiki/Folder/New.html');
  assert.equal(h.current, 'wiki/Folder/New.html');
  assert.equal(h.forward(), 'sources/Other.html');
  assert.equal(h.back(), 'wiki/Folder/New.html');
  assert.equal(h.back(), 'ch-1');
  assert.equal(h.back(), 'wiki/Folder/New.html');
  assert.equal(h.canBack, false);
});

test('a rename onto the stop beside it leaves one stop', () => {
  const h = new PageHistory();
  h.visit('wiki/A.html');
  h.visit('wiki/B.html');
  h.visit('ch-1');
  h.rename('wiki/A.html', 'wiki/B.html');
  assert.equal(h.current, 'ch-1');
  assert.equal(h.back(), 'wiki/B.html');
  assert.equal(h.canBack, false, 'A and B were one page after the rename');
  h.rename('ch-9', 'ch-10');
  assert.equal(h.current, 'wiki/B.html', 'a rename of an id not on the trail changes nothing');
});

// Rule: the trail says where Back and Forward lead before they are pressed, so their labels
// can name the page, and says nothing where there is no step to take.
test('the stops either side of the current one are named, or null at an end', () => {
  const h = new PageHistory();
  assert.deepEqual([h.previous, h.next], [null, null]);
  h.visit('a');
  h.visit('b');
  assert.deepEqual([h.previous, h.next], ['a', null]);
  h.back();
  assert.deepEqual([h.previous, h.next], [null, 'b']);
  h.rename('b', 'c');
  assert.deepEqual([h.previous, h.next], [null, 'c']);
});

// Rule: a page that is not there to come back to leaves no stop, wherever on the trail it stood, and
// the stops it parted that name one page are one.
test('a page forgotten is no stop any more, before, at or after the one shown', () => {
  const trail = (...ids: string[]) => { const h = new PageHistory(); for (const id of ids) h.visit(id); return h; };
  const ahead = trail('a', 'new');
  ahead.back();
  ahead.forget('new');
  assert.deepEqual([ahead.current, ahead.next], ['a', null]);
  const behind = trail('a', 'new', 'b');
  behind.forget('new');
  assert.deepEqual([behind.current, behind.previous], ['b', 'a']);
  const between = trail('a', 'new', 'a');
  between.forget('new');
  assert.deepEqual([between.current, between.previous, between.next], ['a', null, null]);
  const shown = trail('a', 'new');
  shown.forget('new');
  assert.equal(shown.current, 'a');
  const first = trail('new', 'b');
  first.back();
  first.forget('new');
  assert.deepEqual([first.current, first.previous, first.next], ['b', null, null]);
  const only = trail('new');
  only.forget('new');
  assert.equal(only.current, null);
  only.visit('b');
  assert.equal(only.current, 'b');
});
