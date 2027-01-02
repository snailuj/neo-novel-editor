// What "Go to a note or book" lists for what is typed, and what each row says of where it leads.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { NameRow } from '../../src/hoard/names/types.ts';
import { all, listed, used, type Item } from '../../src/palette/go-list.ts';

const note = (id: string, more: Partial<NameRow> = {}): NameRow => {
  const parts = id.split('/');
  return { id, title: parts.at(-1)!.replace('.html', ''), folder: parts.slice(0, -1).join('/'), aliases: [], words: 100, mtime: 0, ...more };
};
const NOTES = [
  note('projects/Low Water.html', { mtime: 40 }),
  note('lore/Coast/Tide tables.html', { aliases: ['Low water times'], mtime: 30 }),
  note('writing/Swallows at the water gate.html', { mtime: 20 }),
  note('inbox/Rope.html', { mtime: 10 }),
];
const BOOKS = [
  { id: 'book-low', title: 'Low Water', modified: '1970-01-01T00:00:00.035Z', kind: '' },
  { id: 'book-loose', title: 'Harbour lights', modified: '', kind: '' },
  { id: 'book-cover', title: 'Low Water', modified: '', kind: 'cover' },
];
const SHELVES = [{ name: 'My books', bookIds: ['book-low', 'book-cover'] }];
const key = (name: string) => name.normalize('NFC').trim().toLowerCase();
const LIBRARY = all(NOTES, BOOKS, SHELVES, key);
const says = ({ kind, name, under, place }: Item) => [kind, name, under, place].filter(Boolean).join(' | ');
const list = (typed: string, { recent = [] as string[], here = [] as string[], library = LIBRARY } = {}) => listed(library, typed, recent, here);

test('notes and books are one list, the best match first, and each row says where it leads', () => {
  assert.deepEqual(list('low wat').map(says), [
    'book | Low Water | Book, on My books',
    'note | Low Water | Projects',
    'note | Low water times | Old name, in Tide tables | Lore / Coast',
    'note | Swallows at the water gate | Writing',
    'make | Make a new note called “low wat” | In Inbox',
  ]);
  assert.equal(list('harbour').map(says)[0], 'book | Harbour lights | Book', 'a book on no shelf is a book for all that');
});

test('the letters to underline are the ones typed, in the name that is shown', () => {
  for (const item of list('low wat').filter(({ kind }) => kind !== 'make')) {
    const letters = item.ranges.map(([from, to]) => item.name.slice(from, to)).join('').toLowerCase().replaceAll(' ', '');
    assert.equal(letters, 'lowwat', says(item));
  }
});

test('with nothing typed: what was used lately, the newest first, then by when it was last changed, and no row makes a note', () => {
  const recent = ['inbox/Rope.html', 'book:book-loose', 'lore/Gone.html'];
  assert.deepEqual(list('', { recent }).map(({ id }) => id), [
    'inbox/Rope.html', 'book:book-loose', 'projects/Low Water.html', 'book:book-low', 'lore/Coast/Tide tables.html', 'writing/Swallows at the water gate.html',
  ]);
  assert.deepEqual(list('  ', { recent }), list('', { recent }), 'a space is nothing');
});

test('what the writer is in already is left out while nothing is typed, unless there is nothing else, and is found by its name', () => {
  const here = ['inbox/Rope.html', 'book:book-low'];
  const ids = list('', { recent: here, here }).map(({ id }) => id);
  assert.equal(ids.length, 4);
  assert.ok(here.every((id) => !ids.includes(id)));
  assert.equal(list('rope', { here })[0]!.id, 'inbox/Rope.html');
  const one = all([NOTES[3]!], [], [], key);
  assert.deepEqual(list('', { here, library: one }).map(({ id }) => id), ['inbox/Rope.html']);
});

test('the row that makes a note is there for every name but one that a note or a book goes by, and never before the notes are known', () => {
  const makes = (typed: string, library = LIBRARY) => list(typed, { library }).filter(({ kind }) => kind === 'make').length;
  for (const typed of ['zzz', 'rop', 'Low water time', 'Harbour light', 'Ropé']) assert.equal(makes(typed), 1, typed);
  for (const typed of ['Rope', ' ROPE ', 'low water', 'Low water TIMES', 'harbour lights', '', ' ']) assert.equal(makes(typed), 0, typed);
  const unread = all(null, BOOKS, SHELVES, key);
  assert.equal(makes('zzz', unread), 0);
  assert.deepEqual(list('low', { library: unread }).map(({ kind }) => kind), ['book'], 'the books that are known are there all the same');
  assert.deepEqual(list('low', { library: all(NOTES, null, [], key) }).map(({ kind }) => kind), ['note', 'note', 'note', 'make']);
});

test('who goes by a name: a note by its title before one by an old name, and either before a book; a page of a bound book is none', () => {
  const library = all([note('inbox/Quay.html', { aliases: ['Rope', 'Harbour lights'] }), ...NOTES], [...BOOKS, { id: 'book-back', title: 'Back cover', kind: 'cover' }], SHELVES, key);
  const by = (name: string) => { const owner = library.owner!(name); return owner && [owner.by, owner.id, owner.title]; };
  assert.deepEqual(by('ROPE'), ['title', 'inbox/Rope.html', 'Rope']);
  assert.deepEqual(by('low water'), ['title', 'projects/Low Water.html', 'Low Water']);
  assert.deepEqual(by('low water times'), ['old name', 'lore/Coast/Tide tables.html', 'Tide tables']);
  assert.deepEqual(by('harbour lights'), ['old name', 'inbox/Quay.html', 'Quay']);
  assert.deepEqual(LIBRARY.owner!('harbour lights'), { id: 'book:book-loose', by: 'book', title: 'Harbour lights' });
  assert.equal(by('Back cover'), undefined);
  assert.equal(by('zzz'), undefined);
});

test('two notes of one name each say their folder, and a name that reads as HTML is its own letters', () => {
  const library = all([note('lore/Coast/Bell.html'), note('writing/Bell.html'), note('inbox/x.html', { title: '<b>Bell</b> & co' })], [], [], key);
  assert.deepEqual(list('bell', { library }).filter(({ kind }) => kind === 'note').map(says), ['note | Bell | Lore / Coast', 'note | Bell | Writing', 'note | <b>Bell</b> & co | Inbox']);
});

test('what was used lately is kept newest first, once each, and no more than fifty', () => {
  assert.deepEqual(used(['a', 'b', 'c'], 'c'), ['c', 'a', 'b']);
  const many = Array.from({ length: 60 }, (_, i) => `n${i}`).reduce((ids, id) => used(ids, id), [] as string[]);
  assert.equal(many.length, 50);
  assert.equal(many[0], 'n59');
});

test('three thousand notes are gone through well within 50 ms for each key', () => {
  const words = ['Harbour', 'Lantern', 'Tide', 'Rope', 'Gull', 'Weather', 'Keeper', 'Bell', 'Chain', 'Ferry'];
  const many = Array.from({ length: 3000 }, (_, i) => note(`lore/Coast/${words[i % 10]} ${words[Math.floor(i / 10) % 10]} and the ${words[Math.floor(i / 100) % 10]} ${i}.html`, { aliases: [`Old ${words[(i + 3) % 10]} ${i}`], mtime: i }));
  const library = all(many, BOOKS, SHELVES, key);
  list('w', { library }); // the first look prepares each name
  const keys = ['h', 'ha', 'har', 'harb', 'harbour b', 'hbr', 'zzz', ''];
  // each key five times, turn about, and the quickest counts: it is the one a busy machine held up least
  const turns = Array.from({ length: 5 }, () => keys.map((typed) => {
    const start = performance.now();
    list(typed, { library });
    return performance.now() - start;
  }));
  for (const [i, typed] of keys.entries()) {
    const ms = Math.min(...turns.map((times) => times[i]!));
    assert.ok(ms < 50, `"${typed}" took ${ms.toFixed(1)} ms at its quickest`);
  }
});
