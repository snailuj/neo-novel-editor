// Rules for searching the library's files:
// - every book's chapters are searched, in their order, the books by title, each book its
//   own group; the open book is left to the window;
// - every page of every tree is searched too, each tree its own group ahead of the books,
//   and a hit names its page by id;
// - before each search only chapters whose files changed are read again, and one gone
//   from a book, or a book gone, is gone from the results;
// - an iCloud placeholder is never read, and a book.json that does not read is passed
//   over; both are counted;
// - the pages scope keeps the search to the page trees, and scope all searches both;
// - a note is found by the properties in its head: plain words give one hit for them, and
//   a filter keeps the search to the notes it holds for, leaving out the books;
// - a filter key no note has is named;
// - a note with a broken head is searched by its words and by what the head still gives,
//   and one whose properties cannot be read at all is searched by its words, and logged.
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { LibraryIndex } from '../../src/hoard/search/library.ts';
import { tempDir } from './server/history/git-support.ts';

type T = Parameters<typeof tempDir>[0];

function library(t: T) {
  const root = tempDir(t);
  const book = (id: string, title: string, chapters: Record<string, string>, titles: Record<string, string> = {}) => {
    mkdirSync(path.join(root, id, 'chapters'), { recursive: true });
    writeFileSync(path.join(root, id, 'book.json'), JSON.stringify({ id, title, chapterOrder: Object.keys(chapters), chapterTitles: titles }));
    for (const [chId, html] of Object.entries(chapters)) writeFileSync(path.join(root, id, 'chapters', `${chId}.html`), html);
  };
  const touch = (rel: string, html: string) => {
    const file = path.join(root, rel);
    writeFileSync(file, html);
    const later = new Date(Date.now() + 5_000);
    utimesSync(file, later, later);
  };
  const page = (id: string, html: string) => {
    const file = path.join(root, ...id.split('/'));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  };
  return { root, book, touch, page };
}

const shape = (r: Awaited<ReturnType<LibraryIndex['search']>>) =>
  r.groups.map((g) => ['bookId' in g ? g.bookTitle : g.title, g.hits.map((h) => `${'page' in h ? h.page : h.chapter}:${h.pIdx}:${h.match}`)]);

test('books are searched by title, each its own group, the open book left out', async (t) => {
  const { root, book } = library(t);
  book('book-zed-1', 'Zed', { c1: '<p>The harbour at night.</p>' });
  book('book-abe-1', 'Abe', { c1: '<p>No.</p>', c2: '<p>A <i>harbour</i> wall.</p>' }, { c2: 'Walls' });
  book('book-open-1', 'Open', { c1: '<p>harbour</p>' });
  book('book-atlas-1', 'Atlas', { p1: '<p data-block="a1">Harbour</p><p data-block="a2">Stone harbour.</p>' }, { p1: 'Harbour' });
  const index = new LibraryIndex();
  const found = await index.search(root, { text: 'harbour', scope: 'all', open: 'book-open-1', limit: 50, cap: 500 });
  assert.deepEqual(shape(found), [
    ['Abe', ['Walls:0:harbour']],
    ['Atlas', ['Harbour:0:Harbour', 'Harbour:0:Harbour', 'Harbour:1:harbour']],
    ['Zed', ['Chapter 1:0:harbour']],
  ]);
  assert.deepEqual([found.total, found.capped], [5, false]);
  assert.deepEqual(found.groups[1]!.hits.map((h) => h.kind), ['title', 'text', 'text']);
});

test('only changed chapters are read again, and gone ones drop out', async (t) => {
  const { root, book, touch } = library(t);
  book('book-a-1', 'A', { c1: '<p>old words</p>', c2: '<p>kept words</p>' });
  book('book-b-1', 'B', { c1: '<p>words</p>' });
  const index = new LibraryIndex();
  await index.search(root, { text: 'words', scope: 'all', open: null, limit: 50, cap: 500 });
  const first = index.stats();
  assert.equal(first.read, 5, 'two book.json files and three chapters');
  touch('book-a-1/chapters/c1.html', '<p>new words</p>');
  rmSync(path.join(root, 'book-b-1'), { recursive: true });
  const found = await index.search(root, { text: 'words', scope: 'all', open: null, limit: 50, cap: 500 });
  assert.equal(index.stats().read, 1);
  assert.deepEqual(shape(found), [['A', ['Chapter 1:0:words', 'Chapter 2:0:words']]]);
  assert.equal(found.groups[0]!.hits[0]!.before, 'new ');
});

test('a placeholder is never read and a book.json that does not read is passed over, both counted', async (t) => {
  const { root, book } = library(t);
  book('book-a-1', 'A', { c1: '<p>here</p>', c2: '<p>in the cloud</p>' });
  mkdirSync(path.join(root, 'book-bad-1'));
  writeFileSync(path.join(root, 'book-bad-1', 'book.json'), '{not json');
  const cloud = path.join(root, 'book-a-1', 'chapters', 'c2.html');
  const index = new LibraryIndex({
    platform: 'darwin',
    stat: async (file) => {
      const real = await stat(file);
      return file === cloud ? Object.assign(real, { blocks: 0 }) : Object.assign(real, { blocks: 8 });
    },
  });
  const found = await index.search(root, { text: 'cloud', scope: 'all', open: null, limit: 50, cap: 500 });
  assert.equal(found.total, 0);
  assert.deepEqual([found.cloud, found.unreadable], [1, 1]);
});

test('a word in a sources page is found and the hit names that page id', async (t) => {
  const { root, page } = library(t);
  page('sources/Notes.html', '<p>Nothing.</p><p>The lamp stood by the quay.</p>');
  const found = await new LibraryIndex().search(root, { text: 'lamp', scope: 'all', open: null, limit: 50, cap: 500 });
  assert.deepEqual(shape(found), [['Sources', ['sources/Notes.html:1:lamp']]]);
  const [hit] = found.groups[0]!.hits;
  assert.deepEqual(['page' in hit!, 'bookId' in hit!, hit!.kind], [true, false, 'text']);
  assert.equal('tree' in found.groups[0]! && found.groups[0].tree, 'sources');
});

test('a word in a nested wiki page is found, and a page title is searched too', async (t) => {
  const { root, page } = library(t);
  page('wiki/Places/Harbour Town/Quay.html', '<p>Nets hang on the quay.</p>');
  const found = await new LibraryIndex().search(root, { text: 'quay', scope: 'all', open: null, limit: 50, cap: 500 });
  assert.deepEqual(shape(found), [['Wiki', ['wiki/Places/Harbour Town/Quay.html:0:Quay', 'wiki/Places/Harbour Town/Quay.html:0:quay']]]);
  assert.deepEqual(found.groups[0]!.hits.map((h) => h.kind), ['title', 'text']);
});

test('scope pages finds no book chapters and scope all finds both, the wiki tree ahead of sources', async (t) => {
  const { root, book, page } = library(t);
  book('book-a-1', 'A', { c1: '<p>A tide rose.</p>' });
  page('sources/Almanac.html', '<p>The tide table.</p>');
  page('wiki/Moon.html', '<p>It pulls the tide.</p>');
  const index = new LibraryIndex();
  const pages = await index.search(root, { text: 'tide', scope: 'pages', open: null, limit: 50, cap: 500 });
  assert.deepEqual(pages.groups.map((g) => 'tree' in g && g.tree), ['wiki', 'sources']);
  assert.equal(pages.total, 2);
  const all = await index.search(root, { text: 'tide', scope: 'all', open: null, limit: 50, cap: 500 });
  assert.deepEqual(all.groups.map((g) => ('tree' in g ? g.tree : g.bookTitle)), ['wiki', 'sources', 'A']);
  assert.equal(all.total, 3);
});

test('limit and cap bound page hits as they bound chapter hits', async (t) => {
  const { root, page } = library(t);
  for (const n of [1, 2, 3, 4]) page(`sources/S${n}.html`, '<p>reef reef</p>');
  const index = new LibraryIndex();
  const limited = await index.search(root, { text: 'reef', scope: 'pages', open: null, limit: 3, cap: 500 });
  assert.deepEqual([limited.total, limited.groups[0]!.hits.length, limited.groups[0]!.total, limited.capped], [8, 3, 8, false]);
  const capped = await index.search(root, { text: 'reef', scope: 'pages', open: null, limit: 3, cap: 5 });
  assert.deepEqual([capped.total, capped.capped], [5, true]);
});

test('only changed pages are read again, and a page gone drops out', async (t) => {
  const { root, page, touch } = library(t);
  page('sources/A.html', '<p>old surf</p>');
  page('wiki/B.html', '<p>surf</p>');
  const index = new LibraryIndex();
  await index.search(root, { text: 'surf', scope: 'pages', open: null, limit: 50, cap: 500 });
  assert.equal(index.stats().read, 2);
  touch('sources/A.html', '<p>new surf</p>');
  rmSync(path.join(root, 'wiki', 'B.html'));
  const found = await index.search(root, { text: 'surf', scope: 'pages', open: null, limit: 50, cap: 500 });
  assert.equal(index.stats().read, 1);
  assert.deepEqual(shape(found), [['Sources', ['sources/A.html:0:surf']]]);
  assert.equal(found.groups[0]!.hits[0]!.before, 'new ');
});

test('a page placeholder is never read, and counted', async (t) => {
  const { root, page } = library(t);
  page('sources/Here.html', '<p>shoal here</p>');
  page('sources/Away.html', '<p>shoal away</p>');
  const away = path.join(root, 'sources', 'Away.html');
  const index = new LibraryIndex({
    platform: 'darwin',
    stat: async (file) => Object.assign(await stat(file), { blocks: file === away ? 0 : 8 }),
  });
  const found = await index.search(root, { text: 'shoal', scope: 'pages', open: null, limit: 50, cap: 500 });
  assert.deepEqual(shape(found), [['Sources', ['sources/Here.html:0:shoal']]]);
  assert.equal(found.cloud, 1);
});

const note = (head: string, body = '<p>Nothing.</p>') => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>A note</title>
${head}
</head>
<body>
${body}
</body>
</html>
`;
const meta = (name: string, content: string) => `<meta name="${name}" content="${content}">`;

function noted(t: T) {
  const lib = library(t);
  lib.page('lore/Ferry.html', note([
    meta('type', 'lore'), meta('draft_status', 'revising'), meta('pipeline.state', 'with the editor'),
    meta('tags', 'sea-glass'), meta('tags', 'storm'), '<link rel="topic" href="../lore/Tide%20Table.html">', meta('created', '2026-12-05'),
  ].join('\n'), '<p>The ferry is revising its hours.</p>'));
  lib.page('lore/Quay.html', note([meta('draft_status', 'published'), meta('tags', 'storm'), meta('created', '2026-11-30')].join('\n'), '<p>The harbour wall.</p>'));
  lib.page('sources/Plain.html', '<p>A revising storm in the harbour.</p>');
  lib.book('book-a-1', 'Storms', { c1: '<p>The harbour storm, revising.</p>' });
  return lib;
}

const asked = (root: string, text: string, more: Partial<{ scope: 'all' | 'pages'; limit: number; cap: number }> = {}) =>
  new LibraryIndex().search(root, { text, scope: 'all', open: null, limit: 50, cap: 500, ...more });
const listed = (r: Awaited<ReturnType<LibraryIndex['search']>>) =>
  r.groups.flatMap((g) => g.hits.map((h) => ['page' in h ? h.page : h.chapter, h.kind, h.property ?? '', h.match].join(' ')));

test('a filter finds the notes it holds for, by a single value, a list, a nested key, a topic or a date', async (t) => {
  const { root } = noted(t);
  const found = async (text: string) => listed(await asked(root, text));
  assert.deepEqual(await found('draft_status:revising'), ['lore/Ferry.html property draft_status revising']);
  assert.deepEqual(await found('tag:storm'), ['lore/Ferry.html property tags storm', 'lore/Quay.html property tags storm']);
  assert.deepEqual(await found('tag:storm tag:sea'), ['lore/Ferry.html property tags storm']);
  assert.deepEqual(await found('tag:storm tag:calm'), []);
  assert.deepEqual(await found('state:editor'), ['lore/Ferry.html property pipeline.state editor']);
  assert.deepEqual(await found('topic:"tide table"'), ['lore/Ferry.html property topics Tide Table']);
  assert.deepEqual(await found('created:2026-12'), ['lore/Ferry.html property created 2026-12']);
  assert.deepEqual(await found('tag:calm'), []);
});

test('a filter turned round, or asking only that a property is there, lists notes with no value to show', async (t) => {
  const { root } = noted(t);
  assert.deepEqual(listed(await asked(root, '-draft_status:published')), ['lore/Ferry.html property  ', 'sources/Plain.html property  ']);
  assert.deepEqual(listed(await asked(root, '[draft_status]')), ['lore/Ferry.html property  ', 'lore/Quay.html property  ']);
  assert.deepEqual(listed(await asked(root, '-[draft_status]')), ['sources/Plain.html property  ']);
});

test('a filter only narrows the plain search: whatever the words alone find in a note it holds for is found with it, and no book is searched', async (t) => {
  const { root } = noted(t);
  const found = await asked(root, 'draft_status:revising revising');
  assert.deepEqual(listed(found), ['lore/Ferry.html property draft_status revising', 'lore/Ferry.html text  revising']);
  assert.deepEqual(found.groups.map((g) => 'tree' in g), [true]);
  // without the filter the same words reach the other notes and the book
  assert.deepEqual(listed(await asked(root, 'revising')), ['lore/Ferry.html property draft_status revising', 'lore/Ferry.html text  revising', 'sources/Plain.html text  revising', 'Chapter 1 text  revising']);
  assert.deepEqual(listed(await asked(root, '-[nothing] harbour')), ['lore/Quay.html text  harbour', 'sources/Plain.html text  harbour']);
});

test('words found only in a property value are found with a filter too, turned round or not', async (t) => {
  const { root, page } = library(t);
  page('lore/Jetty.html', note([meta('aliases', 'The Quay'), meta('tags', 'sea')].join('\n')));
  page('lore/Mole.html', note([meta('aliases', 'Old Quay'), meta('tags', 'land')].join('\n')));
  assert.deepEqual(listed(await asked(root, 'quay')), ['lore/Jetty.html property aliases Quay', 'lore/Mole.html property aliases Quay']);
  assert.deepEqual(listed(await asked(root, 'quay tag:sea')), ['lore/Jetty.html property aliases Quay']);
  assert.deepEqual(listed(await asked(root, 'quay -tag:sea')), ['lore/Mole.html property aliases Quay']);
});

test('[key] asks for a value that is not blank, so a note with an empty one is found by -[key]', async (t) => {
  const { root, page } = library(t);
  page('lore/Due.html', note(meta('deadline', '2027-01-02')));
  page('lore/Empty.html', note(meta('deadline', '')));
  page('lore/Spaces.html', note(meta('deadline', '   ')));
  page('lore/Later.html', note([meta('deadline', ''), meta('deadline', 'Easter')].join('\n')));
  page('lore/None.html', note(''));
  const found = async (text: string) => (await asked(root, text)).groups.flatMap((g) => g.hits.map((h) => 'page' in h && h.page));
  assert.deepEqual(await found('[deadline]'), ['lore/Due.html', 'lore/Later.html']);
  assert.deepEqual(await found('-[deadline]'), ['lore/Empty.html', 'lore/None.html', 'lore/Spaces.html']);
  // the empty ones have the key, so it is not one no note has
  assert.deepEqual((await asked(root, '[deadline]')).unknown, []);
});

test('a filter key no note has is named, and a key some note has is not', async (t) => {
  const { root } = noted(t);
  assert.deepEqual((await asked(root, 'drat_status:x')).unknown, ['drat_status']);
  assert.deepEqual((await asked(root, '-Drat:x [nothing] tag:storm')).unknown, ['Drat', 'nothing']);
  assert.deepEqual((await asked(root, 'status:revising tag:storm')).unknown, []);
  assert.deepEqual((await asked(root, 'drat_status')).unknown, []);
});

test('limit and cap bound the hits of notes picked by filters, and the hits their properties give', async (t) => {
  const { root, page } = library(t);
  for (const n of [1, 2, 3, 4]) page(`lore/N${n}.html`, note(meta('tags', 'reef'), '<p>reef</p>'));
  const counts = async (text: string, limit: number, cap: number) => {
    const r = await asked(root, text, { limit, cap });
    return [r.groups.reduce((n, g) => n + g.hits.length, 0), r.total, r.capped];
  };
  assert.deepEqual(await counts('tag:reef', 3, 500), [3, 4, false]);
  assert.deepEqual(await counts('tag:reef', 3, 2), [2, 2, true]);
  // a property hit and a text hit a note
  assert.deepEqual(await counts('reef', 3, 500), [3, 8, false]);
  assert.deepEqual(await counts('reef', 9, 5), [5, 5, true]);
});

test('a note changed on disk is found by its new properties and not its old', async (t) => {
  const { root, page, touch } = library(t);
  page('lore/A.html', note(meta('draft_status', 'revising')));
  const index = new LibraryIndex();
  const found = async (text: string) => (await index.search(root, { text, scope: 'pages', open: null, limit: 9, cap: 9 })).total;
  assert.deepEqual([await found('status:revising'), await found('status:published')], [1, 0]);
  touch('lore/A.html', note(meta('draft_status', 'published')));
  assert.deepEqual([await found('status:revising'), await found('status:published')], [0, 1]);
});

test('a note with a broken head is searched by its words, and by the properties the head still gives', async (t) => {
  const { root, page } = library(t);
  page('lore/Torn.html', '<!DOCTYPE html>\n<title>Torn</title>\n<meta name="draft_status" content="revising">\n<meta name="tags" content="cut off\n<body>\n<p>The torn net.</p>\n');
  const found = async (text: string) => listed(await asked(root, text));
  assert.deepEqual(await found('draft_status:revising'), ['lore/Torn.html property draft_status revising']);
  assert.deepEqual(await found('tag:cut'), []);
  assert.deepEqual(await found('torn net'), ['lore/Torn.html text  torn net']);
});

test('a note whose properties cannot be read is searched by its words, and logged at warn', async (t) => {
  const { root, page } = library(t);
  page('lore/Bad.html', note(meta('tags', 'reef'), '<p>A shoal.</p>'));
  page('lore/Good.html', note(meta('tags', 'reef'), '<p>A shoal.</p>'));
  const logged: [string, string, unknown][] = [];
  const index = new LibraryIndex({
    log: (level, message, data) => { logged.push([level, message, data]); },
    values: (html) => {
      if (html.includes('Unreadable')) throw new Error('no head to read');
      return { tags: ['reef'] };
    },
  });
  page('lore/Bad.html', note(meta('tags', 'reef'), '<p>Unreadable shoal.</p>'));
  const search = async (text: string) => listed(await index.search(root, { text, scope: 'pages', open: null, limit: 9, cap: 9 }));
  assert.deepEqual(await search('tag:reef'), ['lore/Good.html property tags reef']);
  assert.deepEqual(await search('shoal'), ['lore/Bad.html text  shoal', 'lore/Good.html text  shoal']);
  const warned = logged.filter(([level]) => level === 'warn');
  assert.deepEqual(warned.map(([, , data]) => data), [{ page: 'lore/Bad.html', why: 'Error: no head to read' }]);
});
