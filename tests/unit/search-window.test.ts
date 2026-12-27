// Rule: when the library search fails, the status line names what was not searched for the
// scope asked: the pages for 'pages', the pages and the other books for 'all'; and a library that
// was not searched is not said to have nothing.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { notSearched, outcome } from '../../src/hoard/search/window.ts';

test('a failed library search names the pages for the pages scope and the pages and other books for everything', () => {
  assert.equal(notSearched('pages', 'worker died'), 'Your pages were not searched: worker died. Search again to retry.');
  assert.equal(notSearched('all', 'worker died'), 'Your pages and other books were not searched: worker died. Search again to retry.');
});

test('nothing found is said only of a library that was searched', () => {
  const none = { groups: [], total: 0, capped: false, cloud: 0, unreadable: 0 };
  assert.equal(outcome('all', 'dusk', [], none, ''), 'Nothing in the library has “dusk”.');
  assert.equal(outcome('all', 'dusk', [], null, 'no answer'), notSearched('all', 'no answer'));
  const live = [{ bookId: 'b', bookTitle: 'B', hits: [], total: 2 }];
  assert.equal(outcome('all', 'dusk', live, null, 'no answer'), `2 matches in 1 group. The first 0 are shown. ${notSearched('all', 'no answer')}`);
});
