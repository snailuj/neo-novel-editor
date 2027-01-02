// Rule, Blanks-Are-Not-Notes: a template (a page of templates/) is in the folder tree and in
// pages.names, and no reader of notes returns it: not search, by words or by properties, Ctrl+O,
// the "[" list, the list a book's hub is chosen from, the notes changed lately, a note's backlinks, the Ripple, the librarian's checks
// or hub tables. It is still a page to what keeps a page's
// marks and history. One note is put in each tree, and each reader is asked which it returns.
import './note-editor/kit.ts';
import { offered } from './note-editor/link-draft.ts';
import { host as plain, mount, press, select, type } from './note-editor/mount.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Companion } from '../../src/hoard/companion/store.ts';
import { MarkStore } from '../../src/hoard/marks/store.ts';
import { NoteIndex } from '../../src/hoard/names/note-index.ts';
import type { Tree } from '../../src/hoard/pages/identity.ts';
import { Lately } from '../../src/hoard/pages/lately.ts';
import { typedNotes } from '../../src/hoard/pages/typed.ts';
import { readLibrary } from '../../src/hoard/ripple/library.ts';
import { reconcile, type ReconcileInput } from '../../src/hoard/ripple/reconcile.ts';
import { fold } from '../../src/hoard/ripple/rulings.ts';
import { librarianInTree } from '../../src/hoard/review/edit.ts';
import { ownerOf } from '../../src/hoard/review/owner.ts';
import { chooseHub } from '../../src/hoard/book/choose-hub.ts';
import { LibraryIndex } from '../../src/hoard/search/library.ts';
import { noteLinks } from '../../src/hoard/wiki/note-edit.ts';
import { buildTree, madeHtml, rowName, visibleRows } from '../../src/hoard/wiki/tree.ts';
import { HOARD_LAYOUT } from '../../src/librarian/scheme.ts';
import { candidatesOf } from '../../src/librarian/tables/query.ts';
import { readVault } from '../../src/librarian/vault-fs.ts';
import { choicesFor, type Choices } from '../../src/palette/choose-list.ts';
import { all } from '../../src/palette/go-list.ts';
import { Gate } from '../../server/history/gate.ts';
import { LIBRARY_LAYOUT } from '../../server/history/layout.ts';
import { ATTRIBUTE_LINES } from '../../server/history/start.ts';
import { marksPathFor } from '../../server/merge/marks.ts';
import { pagesLibrary } from './pages-support.ts';

// written out here, so a tree taken out of the lists in identity.ts fails
const NOTES: Record<Tree, string> = { wiki: 'Kelp', lore: 'Dulse', projects: 'Laver', sources: 'Wrack', writing: 'Samphire', inbox: 'Thrift', templates: 'Sorrel' };
const EVERY = ['inbox', 'lore', 'projects', 'sources', 'templates', 'wiki', 'writing'];
const READ = ['inbox', 'lore', 'projects', 'sources', 'wiki', 'writing'];
const ANCHOR = 'lore/Anchorage.html';

const idOf = (tree: string) => `${tree}/${NOTES[tree as Tree]}.html`;
/** A note with a word, a project, a link, a typed suggestion, and one thing for each of the gate's rules. */
const noteOf = (tree: string) => ['<!doctype html>', '<meta charset="utf-8">', `<title>${NOTES[tree as Tree]}</title>`,
  '<meta name="project" content="tide">', '<meta name="mystery" content="x">', '<body>', `<h1>${NOTES[tree as Tree]}</h1>`,
  `<p data-block="b-${tree}">quern-${tree} {++more++} at <a href="../lore/Anchorage.html">Anchorage</a> [[Nowhere#^x]]</p>`,
  '<p data-block="no!">x</p>', '</body>', ''].join('\n');

/** The trees of the notes among these page ids or titles. */
const treesOf = (found: readonly string[]) => [...new Set(found.flatMap((it) =>
  Object.keys(NOTES).filter((tree) => it === idOf(tree) || it === NOTES[tree as Tree])))].sort();

/** What the writer is asked as they choose the hub of a book with this title. */
async function hubAsked({ store, names }: ReturnType<typeof fixture>, title: string): Promise<Choices> {
  let asked: Choices | undefined;
  Object.assign(window, { NeoPalette: { chooseNote: (choice: Choices) => { asked = choice; return Promise.resolve(null); } } });
  const invoke = async (channel: string) => (channel === 'pages.list' ? store.list() : names.names());
  await chooseHub({ invoke, book: () => ({ id: 'book-a', title }) } as never, {} as never)(() => {});
  Reflect.deleteProperty(window, 'NeoPalette');
  return asked!;
}

function fixture(t: { after(fn: () => void): void }) {
  const lib = pagesLibrary(t);
  for (const tree of Object.keys(NOTES)) lib.put(idOf(tree), noteOf(tree));
  lib.put(ANCHOR, '<!doctype html>\n<title>Anchorage</title>\n<body>\n<p>Deep water.</p>\n</body>\n');
  lib.put('.neo/scheme.json', '{}');
  const log = lib.log as never;
  const names = new NoteIndex(lib.store, log);
  return { ...lib, log, names };
}

test('which readers return a note of each tree', async (t) => {
  const lib = fixture(t);
  const { library, store, names, log } = lib;
  const pages = await store.list();
  const rows = (await names.names()).rows!;
  const returned: Record<string, string[]> = {};

  returned['folder tree'] = treesOf(visibleRows(buildTree(pages), new Set(EVERY)).map((row) => row.name));
  returned['pages.names'] = treesOf(rows.map((row) => row.id));
  returned['backlinks'] = treesOf((await names.backlinks(ANCHOR)).map((b) => b.id));
  returned['names no note has yet'] = treesOf((await names.deadNames()).names.flatMap((dead) => dead.notes));

  const search = async (text: string) => {
    const found = await new LibraryIndex().search(library, { text, scope: 'pages', open: null, limit: 100, cap: 1000 });
    return treesOf(found.groups.flatMap((g) => ('tree' in g ? g.hits.map((h) => h.page) : [])));
  };
  returned['search'] = await search('quern');
  returned['search by words and a property'] = await search('quern project:tide');
  returned['search by a property alone'] = await search('project:tide');

  returned['changed lately, by the files'] = treesOf((await new Lately(store, async () => null, Promise.resolve(), log).list()).map((n) => n.id));
  const times = new Map(Object.keys(NOTES).map((tree) => [idOf(tree), { writer: 1 }]));
  returned['changed lately, by the history'] = treesOf((await new Lately(store, async () => ({ times, open: new Set() }), Promise.resolve(), log).list()).map((n) => n.id));

  const go = all(rows, [], [], (name) => name.toLowerCase());
  returned['Ctrl+O rows'] = treesOf(go.rows.map((row) => row.id));
  returned['Ctrl+O owners'] = treesOf(Object.values(NOTES).filter((title) => go.owner!(title)));

  // the list a hub is chosen from, and the names a new one cannot have
  const makes = new Map<string, string>();
  for (const [tree, title] of Object.entries(NOTES)) {
    const asked = await hubAsked(lib, title);
    makes.set(tree, asked.make.words);
    returned['hubs to choose from'] = treesOf(choicesFor(asked, '').map(({ id }) => id));
  }
  returned['names no new hub has'] = [...makes].filter(([tree, words]) => !words.includes(`“${NOTES[tree as Tree]}”`)).map(([tree]) => tree).sort();

  const links = noteLinks({ from: () => ANCHOR, pages: () => pages, names: () => rows, recent: () => [], open() {}, missing() {}, outside() {} });
  returned['[ list'] = treesOf(links.suggestNotes('').map((hit) => hit.title));

  const ripple = await readLibrary({ root: library, store, ownerOf: (root, page) => ownerOf(root, page), log });
  returned['Ripple pages'] = treesOf(ripple.pages.map((p) => p.id));

  const at = '2026-12-28T00:00:00.000Z';
  const [before, head] = ['a'.repeat(40), 'b'.repeat(40)];
  const input = (more: Partial<ReconcileInput>): ReconcileInput => ({
    state: fold(JSON.stringify({ version: 1, type: 'cursor', id: 'cursor', at, commit: before, changes: 0 })), pages, head: before, changes: [],
    changed: async () => [], show: async () => null, read: async (id) => (await store.read(id))?.html ?? null, at, log() {}, ...more,
  });
  // every page is handed in, so only reconcile's own choice of trees keeps one out
  const committed = await reconcile(input({
    head,
    changed: async (_from, _to, under) => pages.filter((p) => p.id.startsWith(under)).map((p) => ({ rel: p.id, byAuthor: true })),
    // the record of renames, which show() is asked for too, is not there
    show: async (commit, rel) => (commit === head && rel.endsWith('.html') ? (await store.read(rel))?.html ?? null : null),
  }));
  returned['Ripple jobs from commits'] = treesOf(committed.made.map((job) => job.source.page));
  const changes = Object.keys(NOTES).map((tree) => ({ kind: 'page-updated', page: idOf(tree) }));
  const logged = await reconcile(input({ pages: ripple.pages, changes }));
  returned['Ripple jobs from the change log'] = treesOf(logged.made.map((job) => job.source.page));

  returned['suggestions list'] = treesOf((await typedNotes(store, log)()).map((n) => n.id));

  const marks = new MarkStore({ library: () => library, log });
  const companion = new Companion({ library: () => library, marks, pages: store, log });
  await companion.read({ bookId: 'book-a', chId: 'c1', before: '', after: `<p>${Object.values(NOTES).join(', ')}.</p>` });
  returned['companion names'] = treesOf((await marks.chapter('book-a', 'c1')).map((m) => /^\[\[(\w+)\]\]/.exec(m.thread[0]!.body)![1]!));

  const gate = new Gate({ library: () => library, log: () => {} });
  const citing = { path: 'wiki/Mill.html', text: `<p data-block="m1">${Object.keys(NOTES).map((tree) => `[[${NOTES[tree as Tree]}#^b-${tree}]]`).join(' ')}</p>` };
  const refused = gate.check([citing]).map((f) => f.message);
  returned['citable pages'] = treesOf(Object.values(NOTES).filter((title) => !refused.some((m) => m.startsWith(`[[${title}#`))));
  // the notes staged, as a commit of them all is judged: a staged page counts as listed
  const judged = gate.check([citing, ...Object.keys(NOTES).map((tree) => ({ path: idOf(tree), text: noteOf(tree) }))]);
  returned['judged by the gate'] = treesOf(judged.map((f) => f.path));
  returned['citable when staged'] = treesOf(Object.values(NOTES).filter((title) => !judged.some((f) => f.path === citing.path && f.message.startsWith(`[[${title}#`))));

  const candidates = candidatesOf(readVault(library, HOARD_LAYOUT).notes, HOARD_LAYOUT);
  returned['hub tables'] = treesOf(candidates.filter(([, fm]) => fm['project'] === 'tide').map(([rel]) => rel));
  returned['library layout'] = LIBRARY_LAYOUT.librarianDirs.map((dir) => dir.slice(0, -1)).sort();

  assert.deepEqual(returned, {
    'folder tree': EVERY,
    'pages.names': EVERY,
    'backlinks': READ,
    'names no note has yet': READ,
    'search': READ,
    'search by words and a property': READ,
    'search by a property alone': READ,
    'changed lately, by the files': READ,
    'changed lately, by the history': READ,
    'Ctrl+O rows': READ,
    'Ctrl+O owners': READ,
    'hubs to choose from': ['projects'],
    'names no new hub has': READ,
    '[ list': READ,
    'Ripple pages': READ,
    // inbox/ is not yet filed, so a commit there is no job
    'Ripple jobs from commits': ['lore', 'projects', 'sources', 'wiki', 'writing'],
    'Ripple jobs from the change log': READ,
    'suggestions list': READ,
    'companion names': READ,
    'citable pages': READ,
    'judged by the gate': READ,
    'citable when staged': READ,
    // the librarian's command line keeps no notes in wiki/, and captures in inbox/
    'hub tables': ['lore', 'projects', 'sources', 'writing'],
    'library layout': READ,
  });
  assert.equal(rowName(visibleRows(buildTree(pages), new Set()).at(-1)!), 'Templates', 'the last folder of the tree, by its name');
});

test('templates take none of the places of the notes changed lately, and keep their own dates', async (t) => {
  const { store, log, put } = fixture(t);
  const ago = (minutes: number) => Date.now() - minutes * 60_000;
  const cards = Array.from({ length: 12 }, (_, i) => `templates/Card ${i}.html`);
  for (const id of cards) put(id, '<p>x</p>');
  // newer than every note: the writer's take ten places, the librarian's its three
  const times = new Map<string, { writer?: number; librarian?: number }>([
    ...cards.map((id, i): [string, object] => [id, i < 6 ? { writer: ago(i + 1) } : { librarian: ago(i + 1) }]),
    [idOf('lore'), { writer: ago(100) }], [idOf('wiki'), { librarian: ago(200) }],
  ]);
  const lately = new Lately(store, async () => ({ times, open: new Set() }), Promise.resolve(), log);
  assert.deepEqual((await lately.list()).map((n) => [n.id, n.by]), [[idOf('lore'), 'writer'], [idOf('wiki'), 'librarian']]);
  const names = new NoteIndex(store, log, () => lately.dates());
  const dated = (await names.names()).rows!.filter((row) => row.mtime > 0).map((row) => row.id);
  assert.deepEqual(dated.filter((id) => id.startsWith('templates/')), cards.slice(0, 6).toSorted());
});

test('the values offered for a property, and their counts, are the notes\' and no template\'s', async (t) => {
  const { names, put } = fixture(t);
  const tagged = (tag: string) => `<!doctype html>\n<title>x</title>\n<meta name="tags" content="${tag}">\n<body>\n<p>x</p>\n</body>\n`;
  put('templates/Tides.html', tagged('swell'));
  put('lore/Tides.html', tagged('ebb'));
  const used = await names.values();
  assert.deepEqual(used['tags'], [{ value: 'ebb', count: 1 }]);
  assert.deepEqual(used['project'], [{ value: 'tide', count: READ.length }]);
});

test('a property that only a template has is one that no note has', async (t) => {
  const { library, put } = fixture(t);
  const holding = (name: string) => `<!doctype html>\n<title>x</title>\n<meta name="${name}" content="low">\n<body>\n<p>x</p>\n</body>\n`;
  put('templates/Tides.html', holding('swell'));
  put('lore/Tides.html', holding('ebb'));
  const unknown = async (text: string) => (await new LibraryIndex().search(library, { text, scope: 'pages', open: null, limit: 100, cap: 1000 })).unknown;
  assert.deepEqual([await unknown('swell:low'), await unknown('ebb:low')], [['swell'], []]);
});

test('the librarian reads nothing into a template that the writer leaves, and writes none', async (t) => {
  const { library, store, log, put } = fixture(t);
  const marks = new MarkStore({ library: () => library, log });
  const companion = new Companion({ library: () => library, marks, pages: store, log });
  const leave = (page: string) => companion.read({ page, before: '', after: '<p>Kelp grows.</p>' });
  assert.deepEqual(await leave(idOf('templates')), { added: 0 });
  assert.deepEqual(await leave(idOf('writing')), { added: 1 });
  // by its properties a note of this kind would be the librarian's: its tree says otherwise
  for (const id of ['templates/Card.html', 'lore/Card.html']) put(id, '<!doctype html>\n<title>Card</title>\n<meta name="type" content="lore">\n<body>\n<p>x</p>\n</body>\n');
  assert.deepEqual([await ownerOf(library, 'templates/Card.html'), await ownerOf(library, 'lore/Card.html')], ['author', 'librarian']);
  assert.deepEqual(await librarianInTree(library, 'templates', log), []);
});

test('a template is made, and keeps its marks and history, as any note does', () => {
  assert.match(madeHtml('templates', 'Sorrel'), /<title>Sorrel<\/title>[\s\S]*<h1>Sorrel<\/h1>/, 'an ordinary HTML note under its title');
  assert.equal(marksPathFor('templates/Deep/Sorrel.html'), '.neo/marks/templates/Deep/Sorrel.html.json');
  assert.ok(ATTRIBUTE_LINES.includes('templates/**/*.html diff=neochapter merge=neochapter -text'));
});

test('the [ list offers no template, not even by its whole name, and that name still leads to it', () => {
  const pages = [ANCHOR, idOf('templates'), idOf('writing')].map((id) => {
    const [tree, name] = id.split('/') as [Tree, string];
    return { id, tree, path: name, title: name.replace('.html', '') };
  });
  const rows = pages.map(({ id, tree, title }) => ({ id, title, folder: tree, aliases: [], words: 40, mtime: 0 }));
  const links = noteLinks({ from: () => ANCHOR, pages: () => pages, names: () => rows, recent: () => [], open() {}, missing() {}, outside() {} });
  const rowsFor = (typed: string) => {
    const editor = mount('<p></p>', { host: { ...plain, ...links } });
    select(editor, 3);
    type(editor, `[${typed}`);
    return offered(editor);
  };
  assert.deepEqual(rowsFor(''), ['*Samphire']);
  assert.deepEqual(rowsFor('Samphire'), ['*Samphire']);
  assert.deepEqual(rowsFor('Sorrel'), ['*none Sorrel']);
  // completed with Tab, the row chosen is still no template
  const completed = mount('<p></p>', { host: { ...plain, ...links } });
  select(completed, 3);
  type(completed, '[Sorrel');
  press(completed, 'Tab');
  assert.deepEqual(offered(completed), ['*none Sorrel']);
  assert.equal(links.noteNamed('Sorrel')!.href, '../templates/Sorrel.html');
});

test('the names not written yet take nothing from a template: not its links, its other names nor itself to point to', async (t) => {
  const { names, store, put, get } = fixture(t);
  const page = (body: string, head = '') => `<!doctype html>\n<title>x</title>\n${head}<body>\n${body}\n</body>\n`;
  const alias = '<meta name="aliases" content="Kombu">\n';
  put('templates/Bladderwrack.html', page('<p>[[Seagrass]]</p>', alias));
  put('lore/Oarweed.html', page('<p>x</p>', alias));
  put('writing/Shore.html', page('<p>[[Seagrass]], [[Bladderwrak]], [[Oarwed]] and [[Kombu]]</p>'));
  const { names: dead } = await names.deadNames();
  assert.deepEqual(dead.map((d) => [d.name, d.notes, d.near.map((n) => n.id)]).filter(([name]) => name !== 'Nowhere'), [
    ['Bladderwrak', ['writing/Shore.html'], []],
    ['Oarwed', ['writing/Shore.html'], ['lore/Oarweed.html']],
    ['Seagrass', ['writing/Shore.html'], []],
  ]);
  const blank = get('templates/Bladderwrack.html');
  const waiting = await names.waiting('Seagrass');
  assert.deepEqual([...waiting.keys()], ['writing/Shore.html']);
  await assert.rejects(store.point('Seagrass', 'templates/Bladderwrack.html', waiting), { code: 'missing' });
  assert.equal((await store.point('Seagrass', 'lore/Oarweed.html', waiting)).notes, 1);
  assert.equal(get('templates/Bladderwrack.html'), blank);
  assert.match(get('writing/Shore.html'), /<a href="\.\.\/lore\/Oarweed\.html">Seagrass<\/a>|\[\[Oarweed\|Seagrass\]\]/);
});

test('another name that a note shares with a template is the note\'s', () => {
  const rows = [['lore/Oarweed.html', 'Oarweed'], ['templates/Card.html', 'Card']].map(([id, title]) => ({ id: id!, title: title!, folder: '', aliases: ['Kombu'], words: 40, mtime: 0 }));
  const links = noteLinks({ from: () => ANCHOR, pages: () => [], names: () => rows, recent: () => [], open() {}, missing() {}, outside() {} });
  assert.equal(links.noteNamed('Kombu')?.href, 'Oarweed.html');
});
