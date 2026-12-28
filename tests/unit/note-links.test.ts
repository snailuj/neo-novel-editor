// Where the links in a note being edited lead (wiki/note-edit.ts). A typed [[link]] goes
// where the reading view takes it: by title, folded as the link grammar folds it, a wiki
// page before a source.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './note-editor/kit.ts';
import { byTitle, noteLinks, type DeadLink } from '../../src/hoard/wiki/note-edit.ts';
import type { NameRow } from '../../src/hoard/names/types.ts';
import type { Listed } from '../../src/hoard/wiki/tree.ts';

const page = (id: string): Listed => {
  const [tree, ...rest] = id.split('/');
  const path = rest.join('/');
  return { id, tree: tree as Listed['tree'], path, title: rest.at(-1)!.replace(/\.html$/, '') };
};
const PAGES = [page('sources/Keeper.html'), page('wiki/People/Keeper.html'), page('sources/Tide Tables.html'), page('wiki/Quay.html')];
const row = (id: string, aliases: string[] = [], mtime = 0, words: number | null = 40): NameRow =>
  ({ id, title: page(id).title, folder: id.slice(0, id.lastIndexOf('/')), aliases, words, mtime });

function setUp(pages = PAGES, names: readonly NameRow[] = [], recent: readonly string[] = []) {
  const seen = { opened: [] as string[], missing: [] as DeadLink[] };
  const outside: string[] = [];
  let list: readonly Listed[] = pages;
  const links = noteLinks({
    from: () => 'wiki/Quay.html',
    pages: () => list,
    names: () => names,
    recent: () => recent,
    open: (id) => seen.opened.push(id),
    missing: (link) => seen.missing.push(link),
    outside: (href) => outside.push(href),
  });
  return { links, seen, outside, read: (next: readonly Listed[]) => { list = next; } };
}

test('a typed name goes where the reading view takes it', () => {
  const cases: [string, string][] = [
    ['Keeper', 'wiki/People/Keeper.html'],
    ['keeper.md', 'wiki/People/Keeper.html'],
    ['Old/KEEPER', 'wiki/People/Keeper.html'],
    ['Tide Tables', 'sources/Tide Tables.html'],
    ['sources/Keeper.html', 'sources/Keeper.html'],
  ];
  for (const [name, id] of cases) {
    const { links, seen } = setUp();
    assert.ok(links.noteNamed(name), name);
    links.openName(name, false);
    assert.deepEqual(seen, { opened: [id], missing: [] }, name);
  }
});

test('a name no page has is missing, and opening it asks for it by that name', () => {
  for (const name of ['Keep', 'The Keeper', 'Tide']) {
    const { links, seen } = setUp();
    assert.ok(!links.noteNamed(name), name);
    links.openName(name, false);
    assert.deepEqual(seen, { opened: [], missing: [{ name }] }, name);
  }
});

test('names are asked of the pages as they were last read', () => {
  const { links, read } = setUp([page('wiki/Quay.html')]);
  assert.ok(!links.noteNamed('Keeper'));
  read(PAGES);
  assert.ok(links.noteNamed('Keeper'));
});

test('a name one note goes by besides its title stands for that note', () => {
  const pages = [page('wiki/Harbour Master.html'), page('wiki/Quay.html'), page('sources/Tide Tables.html')];
  const names = [row('wiki/Harbour Master.html', ['Old Tollen', 'The Boss', 'Quay']), row('wiki/Quay.html', ['The boss']), row('sources/Tide Tables.html')];
  const { links, seen } = setUp(pages, names);
  assert.deepEqual(links.noteNamed('old tollen'), { title: 'Harbour Master', href: 'Harbour%20Master.html', detail: 'wiki', alias: 'Old Tollen' });
  // a title wins over another note's alias, and an alias two notes share stands for neither
  assert.equal(links.noteNamed('Quay')?.title, 'Quay');
  assert.equal(links.noteNamed('Quay')?.alias, undefined);
  assert.equal(links.noteNamed('the boss'), null);
  links.openName('Old Tollen', false);
  links.openName('the boss', false);
  assert.deepEqual(seen, { opened: ['wiki/Harbour Master.html'], missing: [{ name: 'the boss' }] });
});

test('an address stands for the note it leads to, its heading left out', () => {
  const { links } = setUp();
  const keeper = { title: 'Keeper', href: 'People/Keeper.html', detail: 'wiki / People' };
  assert.deepEqual(links.noteAt('People/Keeper.html#early'), keeper);
  assert.deepEqual(links.noteAt('../sources/Keeper.html')?.href, '../sources/Keeper.html');
  for (const href of ['People/Nobody.html', 'https://example.org/Keeper.html', 'chart.pdf', '#early']) assert.equal(links.noteAt(href), null, href);
});

test('the notes offered are the matcher\'s, without the note being written in', () => {
  const names = [row('wiki/Quay.html', ['Keep Wall']), row('wiki/People/Keeper.html', ['Old Tollen'], 5), row('sources/Tide Tables.html', [], 9)];
  const { links } = setUp(PAGES, names, ['wiki/People/Keeper.html']);
  assert.deepEqual(links.suggestNotes('keep'), [{ title: 'Keeper', href: 'People/Keeper.html', detail: 'wiki / People', ranges: [[0, 4]] }]);
  assert.deepEqual(links.suggestNotes('toll'), [{ title: 'Keeper', href: 'People/Keeper.html', detail: 'wiki / People', alias: 'Old Tollen', ranges: [[4, 8]] }]);
  // with nothing typed, those opened lately come first
  assert.deepEqual(links.suggestNotes('').map((n) => n.title), ['Keeper', 'Tide Tables']);
});

test('a note is only started when it is counted and has under 40 words, however a link or the list comes to it', () => {
  const counts: [number | null, boolean][] = [[0, true], [39, true], [40, false], [900, false], [null, false]];
  for (const [words, started] of counts) {
    const { links } = setUp(PAGES, [row('wiki/People/Keeper.html', ['Old Tollen'], 0, words), row('sources/Tide Tables.html')]);
    const found = [links.noteNamed('Keeper'), links.noteNamed('old tollen'), links.noteAt('People/Keeper.html#early'), ...links.suggestNotes('keep')];
    assert.deepEqual(found.map((note) => [note?.title, note?.started ?? false]), found.map(() => ['Keeper', started]), `${words} words`);
    assert.equal(found.length, 4);
    assert.ok(!links.noteNamed('Tide Tables')?.started);
  }
});

test('until the words are counted no note is said to be only started, and each can be found by its title', () => {
  const { links } = setUp(PAGES, byTitle(PAGES));
  const found = [links.noteNamed('Keeper'), links.noteAt('People/Keeper.html'), ...links.suggestNotes('')];
  assert.deepEqual(found.map((note) => note?.title), ['Keeper', 'Keeper', 'Keeper', 'Keeper', 'Tide Tables']);
  for (const note of found) assert.ok(note && !('started' in note), note?.title);
});

test('a link written as an address still opens the page at that address, from the note', () => {
  const { links, seen } = setUp();
  links.openLink('People/Keeper.html#early', false);
  links.openLink('People/Nobody.html', false);
  assert.deepEqual(seen, { opened: ['wiki/People/Keeper.html'], missing: [{ id: 'wiki/People/Nobody.html' }] });
});

test('from a note, only a link that is not to a note goes outside NEO', () => {
  const { links, seen, outside } = setUp();
  const away = ['https://example.org/tide', 'mailto:keeper@example.org', 'file:///etc/hosts', '#early', 'chart.pdf'];
  for (const href of away) links.openLink(href, false);
  links.openLink('People/Keeper.html', false);
  links.openLink('People/Nobody.html', false);
  links.openName('Keeper', false);
  assert.deepEqual(outside, away);
  assert.deepEqual(seen, { opened: ['wiki/People/Keeper.html', 'wiki/People/Keeper.html'], missing: [{ id: 'wiki/People/Nobody.html' }] });
});
