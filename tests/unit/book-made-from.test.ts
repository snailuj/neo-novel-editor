// Rules: `book.made-from` names every book in the library that was made from a page, the newest
// first, and no book made from another. A page keeps its books through a rename, and does not
// take those of a page whose old name it has. A book.json that does not read hides only itself.
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { startBooks } from '../../src/hoard/book/main.ts';
import { pagesLibrary } from './pages-support.ts';

const PAGE = 'writing/The Long Quay.html';

function fixture(t: TestContext) {
  const lib = pagesLibrary(t);
  const handlers = new Map<string, (payload: unknown) => unknown>();
  startBooks({
    handle: (channel: string, fn: (payload: unknown) => unknown) => { handlers.set(channel, fn); },
    log: lib.log,
    paths: { library: () => lib.library },
  } as Parameters<typeof startBooks>[0], lib.store);
  const book = (id: string, meta: Record<string, unknown>) => lib.put(`${id}/book.json`, JSON.stringify({ id, title: id, ...meta }));
  const ask = async (payload: unknown) => handlers.get('book.made-from')!(payload) as Promise<{ id: string; title: string }[]>;
  const ids = async (id: string) => (await ask({ id })).map((b) => b.id);
  return { ...lib, book, ask, ids };
}

test('a page is told the books made from it, the newest first, and no others', async (t) => {
  const { put, book, ask, ids } = fixture(t);
  put(PAGE, '<!doctype html><p>a</p>');
  book('book-old', { title: 'First go', madeFrom: PAGE, created: '2026-01-02T00:00:00.000Z' });
  book('book-new', { title: 'Second go', madeFrom: PAGE, created: '2026-03-04T00:00:00.000Z' });
  book('book-middle', { madeFrom: PAGE, created: '2026-02-03T00:00:00.000Z' });
  book('book-elsewhere', { madeFrom: 'writing/Moths.html', created: '2026-05-06T00:00:00.000Z' });
  book('book-typed', { title: `Not madeFrom ${PAGE}` });
  put('notes/book.json', JSON.stringify({ id: 'notes', title: 'x', madeFrom: PAGE }));
  assert.deepEqual(await ask({ id: PAGE }), [
    { id: 'book-new', title: 'Second go' }, { id: 'book-middle', title: 'book-middle' }, { id: 'book-old', title: 'First go' },
  ]);
  assert.deepEqual(await ids('writing/Nothing.html'), []);
});

test('a copied book folder answers by its own name, and one that has gone is no longer named', async (t) => {
  const { put, book, ids, library } = fixture(t);
  put(PAGE, '<!doctype html><p>a</p>');
  book('book-a copy', { id: 'book-a', madeFrom: PAGE });
  assert.deepEqual(await ids(PAGE), ['book-a copy']);
  rmSync(path.join(library, 'book-a copy'), { recursive: true });
  assert.deepEqual(await ids(PAGE), []);
});

test('a book.json that does not read, or is no book, hides only itself, and is logged', async (t) => {
  const { put, book, ids, lines } = fixture(t);
  put(PAGE, '<!doctype html><p>a</p>');
  book('book-good', { madeFrom: PAGE });
  put('book-torn/book.json', '{"madeFrom": "writing/The Long');
  put('book-list/book.json', '["madeFrom"]');
  put('book-null/book.json', 'null');
  put('book-empty/chapters/c1.html', '<p>x</p>');
  assert.deepEqual(await ids(PAGE), ['book-good']);
  assert.deepEqual(lines.filter((l) => l.level === 'warn').map((l) => /book-\w+/.exec(l.message)?.[0]), ['book-torn'], 'a folder with no book.json yet is no fault');
});

test('a page keeps its books through any number of renames, and back again', async (t) => {
  const { store, put, book, ids } = fixture(t);
  put(PAGE, '<!doctype html><p>a</p>');
  book('book-1', { madeFrom: PAGE });
  await store.rename(PAGE, 'Drafts/Quay.html', null);
  await store.rename('writing/Drafts/Quay.html', 'Quay.html', null);
  assert.deepEqual(await ids('writing/Quay.html'), ['book-1']);
  await store.rename('writing/Quay.html', 'The Long Quay.html', null);
  assert.deepEqual(await ids(PAGE), ['book-1']);
});

test('a page that has taken a renamed page\'s old name is not shown as having made its later books', async (t) => {
  const { store, put, book, ids } = fixture(t);
  put(PAGE, '<!doctype html><p>a</p>');
  await store.rename(PAGE, 'Quay.html', null);
  put(PAGE, '<!doctype html><p>a new page by the old name</p>');
  book('book-of-the-new-page', { madeFrom: PAGE });
  assert.deepEqual(await ids(PAGE), ['book-of-the-new-page']);
  assert.deepEqual(await ids('writing/Quay.html'), []);
});

test('a malformed request is rejected', async (t) => {
  const { ask } = fixture(t);
  for (const bad of [undefined, {}, { id: '' }, { id: 7 }, { id: PAGE, extra: 1 }]) await assert.rejects(ask(bad), TypeError, JSON.stringify(bad));
});

test('a library with no books, or no folder, answers with none', async (t) => {
  const { ids, library } = fixture(t);
  assert.deepEqual(await ids(PAGE), []);
  rmSync(library, { recursive: true });
  assert.deepEqual(await ids(PAGE), []);
});
