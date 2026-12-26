import assert from 'node:assert/strict';
import test from 'node:test';
import { pageState, unsavedPages, type AppHeld } from '../../../src/web/page.ts';
import type { Entry } from '../../../src/web/unsent.ts';

const app = (over: Partial<AppHeld> = {}): AppHeld => ({
  book: { id: 'book-tide', chapterOrder: ['ch-a', 'ch-b'] },
  chapterHTML: { 'ch-a': '<p>Shown.</p>', 'ch-b': '' },
  savedHTML: { 'ch-a': '<p>Shown.</p>', 'ch-b': '' },
  writing: {},
  chapterUnloaded: () => false,
  auxPending: {},
  auxBase: {},
  openAux: null,
  sidecarPending: {},
  sidecarBase: {},
  libraryWritesPending: 0,
  ...over,
});
const entry = (kind: Entry['kind'], path: string) => ({ kind, path, words: 'w', base: null, at: 5, by: 'one', n: 3, sent: [] }) as Entry;
const chapter = entry('chapter', 'book-tide/chapters/ch-a.html');
const state = (held: AppHeld | null, of: Entry) => pageState(() => held)(of);

test('the open book\'s chapter is the page\'s own: busy while its save is to come, else what it shows', () => {
  assert.deepEqual(state(app(), chapter), { busy: false, words: '<p>Shown.</p>', sending: undefined });
  assert.equal(state(app({ writing: { 'ch-a': 1 } }), chapter)?.busy, true);
  assert.equal(state(app({ savedHTML: { 'ch-a': '<p>Older.</p>' } }), chapter)?.busy, true);
});

test('a chapter save on its way is named by the words it carries, and typing since is not part of it', () => {
  assert.equal(state(app(), chapter)?.sending, undefined);
  assert.equal(state(app({ savedHTML: { 'ch-a': '<p>Older.</p>' } }), chapter)?.sending, undefined, 'not yet taken for saving');
  assert.equal(state(app({ writing: { 'ch-a': 1 } }), chapter)?.sending, '<p>Shown.</p>');
  assert.equal(state(app({ writing: { 'ch-a': 1 }, chapterHTML: { 'ch-a': '<p>Shown. More.</p>' } }), chapter)?.sending, '<p>Shown.</p>');
  assert.equal(state(app({ writing: { 'ch-b': 1 } }), chapter)?.sending, undefined);
});

test('what the page does not have is not spoken for, least of all a chapter it could not read', () => {
  assert.equal(state(null, chapter), null);
  assert.equal(state(app({ book: null }), chapter), null);
  assert.equal(state(app({ book: { id: 'book-other', chapterOrder: ['ch-a'] } }), chapter), null);
  assert.equal(state(app({ book: { id: 'book-tide', chapterOrder: ['ch-b'] } }), chapter), null);
  assert.equal(state(app({ chapterUnloaded: (book, ch) => book === 'book-tide' && ch === 'ch-a' }), chapter), null);
  assert.equal(state(app({ chapterHTML: {} }), chapter), null);
});

test('notes pages, lists and the library list are left alone while the page is still saving them', () => {
  const notes = entry('aux', 'book-tide/notes-ch-a.html');
  const stickies = entry('json', 'book-tide/stickies.json');
  const library = entry('json', 'library.json');
  assert.equal(state(app(), notes)?.busy, false);
  assert.equal(state(app({ openAux: 'book-tide/notes-ch-a' }), notes)?.busy, true);
  assert.equal(state(app({ auxPending: { 'book-tide/notes-ch-a': { bookId: 'book-tide', kind: 'notes-ch-a', html: 'x' } } }), notes)?.busy, true);
  assert.equal(state(app(), stickies)?.busy, false);
  assert.equal(state(app({ sidecarPending: { 'book-tide/stickies': { bookId: 'book-tide', name: 'stickies', data: [] } } }), stickies)?.busy, true);
  assert.equal(state(app(), library), null);
  assert.equal(state(app({ libraryWritesPending: 2 }), library)?.busy, true);
});

test('leaving takes every notes page and list the app still holds, with what it last saw of each', () => {
  const held = app({
    auxPending: { 'book-tide/notes': { bookId: 'book-tide', kind: 'notes', html: 'typed' } },
    auxBase: { 'book-tide/notes': 'before' },
    sidecarPending: { 'book-tide/darlings': { bookId: 'book-tide', name: 'darlings', data: [{ id: 'd1' }] } },
  });
  assert.deepEqual(unsavedPages(held), [
    { kind: 'aux', path: 'book-tide/notes.html', words: 'typed', base: 'before' },
    { kind: 'json', path: 'book-tide/darlings.json', words: '[{"id":"d1"}]', base: null },
  ]);
  assert.deepEqual(unsavedPages(null), []);
});
