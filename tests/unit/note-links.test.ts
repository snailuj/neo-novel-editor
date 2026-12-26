// Where the links in a note being edited lead (wiki/note-edit.ts). A typed [[link]] goes
// where the reading view takes it: by title, folded as the link grammar folds it, a wiki
// page before a source.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './note-editor/kit.ts';
import { noteLinks } from '../../src/hoard/wiki/note-edit.ts';
import type { Listed } from '../../src/hoard/wiki/tree.ts';

const page = (id: string): Listed => {
  const [tree, ...rest] = id.split('/');
  const path = rest.join('/');
  return { id, tree: tree as Listed['tree'], path, title: rest.at(-1)!.replace(/\.html$/, '') };
};
const PAGES = [page('sources/Keeper.html'), page('wiki/People/Keeper.html'), page('sources/Tide Tables.html'), page('wiki/Quay.html')];
const NONE = 'There is no note at that link yet.';

function setUp(pages = PAGES) {
  const seen = { opened: [] as string[], told: [] as string[] };
  const outside: string[] = [];
  let list: readonly Listed[] = pages;
  const links = noteLinks({
    from: () => 'wiki/Quay.html',
    pages: () => list,
    open: (id) => seen.opened.push(id),
    tell: (text) => seen.told.push(text),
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
    assert.ok(links.nameExists(name), name);
    links.openName(name, false);
    assert.deepEqual(seen, { opened: [id], told: [] }, name);
  }
});

test('a name no page has is missing, and opening it says so', () => {
  for (const name of ['Keep', 'The Keeper', 'Tide']) {
    const { links, seen } = setUp();
    assert.ok(!links.nameExists(name), name);
    links.openName(name, false);
    assert.deepEqual(seen, { opened: [], told: [NONE] }, name);
  }
});

test('names are asked of the pages as they were last read', () => {
  const { links, read } = setUp([page('wiki/Quay.html')]);
  assert.ok(!links.nameExists('Keeper'));
  read(PAGES);
  assert.ok(links.nameExists('Keeper'));
});

test('a link written as an address still opens the page at that address, from the note', () => {
  const { links, seen } = setUp();
  links.openLink('People/Keeper.html#early', false);
  links.openLink('People/Nobody.html', false);
  assert.deepEqual(seen, { opened: ['wiki/People/Keeper.html'], told: [NONE] });
});

test('from a note, only a link that is not to a note goes outside NEO', () => {
  const { links, seen, outside } = setUp();
  const away = ['https://example.org/tide', 'mailto:keeper@example.org', 'file:///etc/hosts', '#early', 'chart.pdf'];
  for (const href of away) links.openLink(href, false);
  links.openLink('People/Keeper.html', false);
  links.openLink('People/Nobody.html', false);
  links.openName('Keeper', false);
  assert.deepEqual(outside, away);
  assert.deepEqual(seen, { opened: ['wiki/People/Keeper.html', 'wiki/People/Keeper.html'], told: [NONE] });
});
