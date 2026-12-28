// Rules for a search over chapters: titles that hold the phrase come first, then every
// match in the order given, each a place on the words as written with a little of the
// paragraph either side; a phrase never runs from one paragraph into the next; and the
// count stops at the cap, saying so, while only the first few hits are handed back. A page
// whose properties hold the phrase gives one hit for them, between the titles and the
// text; pages picked by filters alone give one hit each, showing what matched.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bind, foldProperties, parseQuery } from '../../src/hoard/search/query.ts';
import { listPages, searchChapters } from '../../src/hoard/search/scan.ts';

const chapters = [
  { bookId: 'b1', chId: 'c1', title: 'The Harbour', paragraphs: ['Gulls over the harbour wall.', 'Nothing here.'] },
  { bookId: 'b1', chId: 'c2', title: 'Tides', paragraphs: ['The HARBOUR at dawn, and the harbour at dusk.'] },
  { bookId: 'b2', chId: 'c9', title: 'Elsewhere', paragraphs: ['harbour', 'wall'] },
];

test('titles first, then each match in order, as places on the words as written', () => {
  const found = searchChapters(chapters, 'Harbour', { limit: 10, cap: 100 });
  assert.deepEqual(found.hits.map((h) => [h.kind, h.chId, h.pIdx, h.off, h.len]), [
    ['title', 'c1', 0, 0, 0],
    ['text', 'c1', 0, 15, 7],
    ['text', 'c2', 0, 4, 7],
    ['text', 'c2', 0, 29, 7],
    ['text', 'c9', 0, 0, 7],
  ]);
  assert.deepEqual([found.total, found.capped], [5, false]);
  assert.deepEqual(found.hits.map((h) => h.match), ['The Harbour', 'harbour', 'HARBOUR', 'harbour', 'harbour']);
});

test('each hit carries the words either side, cut at a word', () => {
  const long = `${'word '.repeat(30)}the harbour wall ${'more '.repeat(30)}`;
  const [hit] = searchChapters([{ bookId: 'b', chId: 'c', title: '', paragraphs: [long] }], 'harbour', { limit: 1, cap: 1 }).hits;
  assert.equal(hit!.match, 'harbour');
  assert.ok(hit!.before.endsWith('word the '), hit!.before);
  assert.match(hit!.before, /^word /);
  assert.match(hit!.after, /more$/);
  assert.ok(hit!.before.length <= 40);
  assert.ok(hit!.after.startsWith(' wall more'));
  assert.ok(hit!.after.length <= 60);
});

test('a phrase never runs across paragraphs', () => {
  assert.equal(searchChapters(chapters, 'harbour wall', { limit: 10, cap: 10 }).total, 1);
});

test('the count stops at the cap and says so; only the first hits come back', () => {
  const many = [{ bookId: 'b', chId: 'c', title: '', paragraphs: Array.from({ length: 50 }, () => 'a a a') }];
  const found = searchChapters(many, 'a', { limit: 3, cap: 100 });
  assert.deepEqual([found.hits.length, found.total, found.capped], [3, 100, true]);
});

test('an empty query finds nothing', () => {
  assert.deepEqual(searchChapters(chapters, '  ', { limit: 10, cap: 10 }), { hits: [], total: 0, capped: false });
});

test('a page is searched like a chapter, and its hits name the page id, not a book or chapter', () => {
  const found = searchChapters(
    [{ page: 'sources/Notes/Reef.html', title: 'Reef', paragraphs: ['Nothing.', 'The reef at low water.'] }],
    'reef', { limit: 10, cap: 10 },
  );
  assert.deepEqual(found.hits.map((h) => [h.kind, h.page, h.title, h.pIdx, h.match]), [['title', 'sources/Notes/Reef.html', 'Reef', 0, 'Reef'], ['text', 'sources/Notes/Reef.html', 'Reef', 1, 'reef']]);
  assert.ok(found.hits.every((h) => !('bookId' in h) && !('chId' in h)));
});

const noted = (name: string, properties: Record<string, string[]>, paragraphs: string[] = ['Nothing.']) =>
  ({ page: `lore/${name}.html`, title: name, paragraphs, properties: foldProperties(properties) });

const pages = [
  noted('Quay', { type: ['harbour'], setting: ['the old harbour town'], tags: ['harbour'] }, ['The harbour wall.']),
  noted('Harbour', { setting: ['inland'] }),
  noted('Buoy', { created: ['harbour'], 'provenance.origin': ['harbour'] }),
];

test('a page whose properties hold the phrase gives one hit for them, after every title and before the text', () => {
  const found = searchChapters(pages, 'Harbour', { limit: 10, cap: 100 });
  assert.deepEqual(found.hits.map((h) => [h.kind, 'page' in h && h.title, h.property, h.before, h.match, h.after]), [
    ['title', 'Harbour', undefined, '', 'Harbour', ''],
    ['property', 'Quay', 'setting', 'the old ', 'harbour', ' town'],
    ['text', 'Quay', undefined, 'The ', 'harbour', ' wall.'],
  ]);
  assert.equal(found.total, 3);
});

test('plain words pass over the bookkeeping, but not the author, the publication or the address', () => {
  const kept = (key: string) => searchChapters([noted('A', { [key]: ['shoal'] })], 'shoal', { limit: 10, cap: 10 }).total;
  assert.deepEqual(['type', 'created', 'modified', 'provenance.origin', 'provenance.legacy'].map(kept), [0, 0, 0, 0, 0]);
  assert.deepEqual(['provenance.author', 'provenance.published', 'provenance.url', 'setting', 'typed'].map(kept), [1, 1, 1, 1, 1]);
});

test('told not to, a search does not look in properties', () => {
  const found = searchChapters(pages, 'harbour', { limit: 10, cap: 100, inProperties: false });
  assert.deepEqual(found.hits.map((h) => h.kind), ['title', 'text']);
});

test('pages picked by filters give one hit each with the value that matched, or with none for a filter that looks for no value', () => {
  const bound = (text: string) => bind(parseQuery(text).filters, new Set(['setting', 'tags', 'type', 'created', 'provenance.origin']));
  const listed = listPages(pages, bound('setting:old'), { limit: 10, cap: 10 });
  assert.deepEqual([listed.hits[0]!.kind, listed.hits[0]!.page, listed.hits[0]!.property, listed.hits[0]!.before, listed.hits[0]!.match, listed.hits[0]!.after],
    ['property', 'lore/Quay.html', 'setting', 'the ', 'old', ' harbour town']);
  const bare = listPages([pages[0]!], bound('[setting]'), { limit: 10, cap: 10 }).hits[0]!;
  assert.deepEqual([bare.kind, bare.property, bare.match, bare.before, bare.after], ['property', undefined, '', '', '']);
});

test('pages picked by filters are counted up to the cap and handed back up to the limit', () => {
  const many = ['A', 'B', 'C', 'D', 'E'].map((n) => noted(n, { tags: ['reef'] }));
  const filters = bind(parseQuery('tag:reef').filters, new Set(['tags']));
  const one = listPages(many, filters, { limit: 2, cap: 4 });
  assert.deepEqual([one.hits.length, one.total, one.capped], [2, 4, true]);
  const all = listPages(many, filters, { limit: 9, cap: 9 });
  assert.deepEqual([all.hits.length, all.total, all.capped], [5, 5, false]);
});
