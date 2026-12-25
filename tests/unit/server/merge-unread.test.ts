// Rule: a card that a device newly closed because its page reads as the card asks stays
// closed only where the server's copy of that page does.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keepUnread } from '../../../server/merge/unread.ts';
import type { Mark } from '../../../src/generated/hoard-marks-v1.js';
import { anchorAt } from '../../../src/hoard/marks/anchor.ts';
import { newMark, transition } from '../../../src/hoard/marks/model.ts';

const at = '2026-12-24T00:00:00.000Z';
const [WAS, ASKED] = ['<p>One.</p><p>Two.</p>', '<p>One.</p><p>Two, mine.</p>'];
const card: Mark = {
  ...newMark({ id: 'm-card1', kind: 'substitution', anchor: anchorAt(['One.', 'Two.'], { pIdx: 1, off: 0, len: 0 }), proposed: 'Two, mine.', who: 'author', at }),
  swap: { page: ['<p>Two.</p>'], card: ['<p>Two, mine.</p>'] },
};
const file = (...marks: Mark[]) => Buffer.from(JSON.stringify({ version: 1, marks }));
const closed = (on?: string, from = card) => transition(from, 'accepted', 'author', at, on);

/** The state each card is taken in, and the pages that were read for it. */
async function taken(p: string, sent: Mark[], before: Mark[] | null, pages: Record<string, string>) {
  const asked: string[] = [];
  const bytes = await keepUnread(p, file(...sent), before && file(...before), async (page) => {
    asked.push(page);
    return pages[page] === undefined ? null : Buffer.from(pages[page]);
  });
  return [JSON.parse(bytes.toString()).marks.map((m: Mark) => [m.state, m.history.length]), asked];
}

test('the page is the chapter the card was read on, or the page the marks file is for', async () => {
  const files: [string, string, string][] = [
    ['.neo/book-b1/chapters/c1.json', 'c1', 'book-b1/chapters/c1.html'],
    ['.neo/book-b1/chapters/c9.json', 'c1', 'book-b1/chapters/c1.html'],
    ['.neo/marks/wiki/People/Orrin.html.json', 'wiki/People/Orrin.html', 'wiki/People/Orrin.html'],
    ['.neo/marks/sources/Notes.html.json', 'sources/Notes.html', 'sources/Notes.html'],
  ];
  for (const [p, on, page] of files) {
    assert.deepEqual(await taken(p, [closed(on)], [card], { [page]: ASKED }), [[['accepted', 1]], [page]], p);
    assert.deepEqual(await taken(p, [closed(on)], [card], { [page]: WAS }), [[['open', 0]], [page]], p);
    assert.deepEqual(await taken(p, [closed(on)], [card], {}), [[['open', 0]], [page]], `${p}, no page`);
  }
});

test('only what this save closed, and only on what the page reads, is asked about', async () => {
  const p = '.neo/book-b1/chapters/c1.json';
  const page = { 'book-b1/chapters/c1.html': WAS };
  assert.deepEqual(await taken(p, [closed('c1')], [closed('c1')], page), [[['accepted', 1]], []], 'closed before');
  assert.deepEqual(await taken(p, [closed()], [card], page), [[['accepted', 1]], []], 'accepted, with the change made');
  const again = transition(closed('c1'), 'open', 'author', at);
  assert.deepEqual(await taken(p, [again], [closed('c1')], page), [[['open', 2]], []], 'opened again');
  assert.deepEqual(await taken(p, [closed('c1', again)], [closed('c1')], page), [[['open', 2]], ['book-b1/chapters/c1.html']], 'and closed again');
  const broken = Buffer.from('{"version":1}');
  assert.equal(await keepUnread(p, broken, null, async () => null), broken);
});
