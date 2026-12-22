// Rules for ordinary HTML notes (whole documents, their properties in <meta>) in a notes
// vault's own folders, end to end on made-up notes:
// - Notes-Change-One-Block: a change to a note changes that block's bytes and no other,
//   whatever kind of block it is;
// - Author-Lines-Are-Suggested: ripple writes over a line the librarian wrote, and only
//   suggests on one the author wrote, on a page with headings, lists and tables too;
// - Notes-Say-Whose-They-Are: a note's own properties say whose it is, and a page of
//   writing/, inbox/ or sources/ is the author's whatever they say;
// - Links-Stay-Real: what the librarian adds to a note links as the note does;
// - Every-Tree-Is-Read: listing, links, the companion, search and every channel's schema
//   take a page of any tree;
// - Note-Links-Are-Never-Broken: a rename or move that a note's link by address would not
//   survive is refused, with nothing moved.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Companion } from '../../src/hoard/companion/store.ts';
import { alignBlame, blameParagraphs } from '../../src/hoard/git/align.ts';
import { type BlameLine, textconvCommand } from '../../src/hoard/git/blame.ts';
import { checkFiles } from '../../src/hoard/git/gate.ts';
import { GitLayer, resolveSettings } from '../../src/hoard/git/layer.ts';
import { paragraphTexts, replaceInner } from '../../src/hoard/html.ts';
import { MarkStore } from '../../src/hoard/marks/store.ts';
import { PageRefused } from '../../src/hoard/pages/identity.ts';
import { titleIndex } from '../../src/hoard/pages/titles.ts';
import { librarianInTree } from '../../src/hoard/review/edit.ts';
import { ownerOf } from '../../src/hoard/review/owner.ts';
import { DEFAULT_BRIEF } from '../../src/hoard/ripple/engine.ts';
import { sha256 } from '../../src/hoard/ripple/rulings.ts';
import { makeRipple } from '../../src/hoard/ripple/wire.ts';
import { LibraryIndex } from '../../src/hoard/search/library.ts';
import { noteBlocks, noteProperties } from '../../src/librarian/html-note.ts';
import { isolateGitConfig, tempDir, tempLibrary } from './git-support.ts';
import { pagesLibrary } from './pages-support.ts';

type T = { after(fn: () => void): void };
const root = fileURLToPath(new URL('../..', import.meta.url));
// written out here, so a tree the code forgets is a failure and not a shorter test
const TREES = ['wiki', 'lore', 'projects', 'sources', 'writing', 'inbox'];
const AT = '2026-11-01T12:00:00.000Z';

const note = (title: string, metas: string, body: string) =>
  `<!doctype html>\n<meta charset="utf-8">\n<title>${title}</title>\n${metas}\n<body>\n<h1>${title}</h1>\n${body}\n</body>\n`;
const LORE = '<meta name="type" content="lore">\n<meta name="provenance.generator" content="a-model">';

// Headings, a list and a table stand before and between the lines under test, so counting
// <p> tags, or lines, lands on the wrong one.
const HARBOUR = note('Harbour', `${LORE}\n<meta name="aliases" content="The Quay">`, `<blockquote data-callout="librarian">An agent has contributed to this file.</blockquote>
<h2>The wall</h2>
<ul>
<li>The wall is made of timber.</li>
<li>The gate is <strong>never</strong> shut.</li>
</ul>
<table>
<tr><td>Tide</td><td>The bell rings twice.</td></tr>
</table>
<p>See <a href="Lighthouse.html">the lighthouse</a>.</p>`);

test('Notes-Change-One-Block: replacing any one block leaves every other byte', () => {
  const texts = paragraphTexts(HARBOUR);
  assert.equal(texts.length, 8);
  assert.equal(noteBlocks(HARBOUR).filter((b) => b.kind === 'p').length, 1, 'the fixture is not a run of <p>');
  texts.forEach((_, i) => {
    const next = replaceInner(HARBOUR, i, 'Changed.');
    assert.deepEqual(paragraphTexts(next), texts.map((t, n) => (n === i ? 'Changed.' : t)));
    assert.deepEqual(next.split('\n').filter((l, n) => l !== HARBOUR.split('\n')[n]).length, 1, 'one line of the file');
  });
});

const blameOf = (html: string, whoOf: (line: string) => BlameLine['who']): BlameLine[] =>
  html.replace(/\n$/, '').split('\n').map((line) => ({ html: line, commit: 'c'.repeat(40), author: '', email: '', time: 0, who: whoOf(line) }));

test('each block of a note is blamed by the lines its words sit on, the author first', () => {
  const wrapped = HARBOUR.replace('<li>The wall is made of timber.</li>', '<li>The wall\nis made of timber.</li>');
  const blamed = blameParagraphs(blameOf(wrapped, (l) => (/^is made|bell/.test(l) ? 'author' : 'librarian')));
  assert.deepEqual(blamed.map((b) => b.text), paragraphTexts(wrapped));
  assert.deepEqual(blamed.filter((b) => b.line.who === 'author').map((b) => b.text), ['The wall\nis made of timber.', 'Tide', 'The bell rings twice.'],
    'a block over two lines is the author\'s when either is, and two cells on a line share it');
  const moved = alignBlame(blameOf(wrapped, () => 'librarian'), paragraphTexts(wrapped).map((t, i) => (i === 3 ? 'Typed since.' : t)));
  assert.deepEqual(moved.flatMap((l, i) => (l ? [] : [i])), [3], 'a block that changed since is no one\'s');
});

const ECHO = 'When you are unsure, say nothing about the page: the writer would rather miss a ripple than undo a wrong one.';
const answer = (lines: object[]) => [{ kind: 'preflight', brief_sha256: sha256(DEFAULT_BRIEF), echo: ECHO }, ...lines].map((l) => JSON.stringify(l)).join('\n');
const STORM = note('Long Storm', LORE, '<p>The long storm broke the <a href="Harbour.html">Harbour</a> wall. It was rebuilt in stone, the gate was shut, the bell was lost, and the Lighthouse keeper moved inland.</p>');

/** A vault with a real history: the librarian's note, then the author's own line in it. */
async function vault(t: T) {
  isolateGitConfig(t, { name: 'Ada Author', email: 'ada@example.com' });
  const { git, library, write: put } = tempLibrary(t);
  await git.run(library, ['init', '-q']);
  const layer = new GitLayer({
    git, library, log: () => {}, settings: resolveSettings({}, () => {}),
    attributesFile: path.join(tempDir(t), 'attributes'),
    textconv: textconvCommand(process.execPath, path.join(root, 'tools', 'git', 'neo-textconv.js')),
  });
  t.after(async () => {
    layer.stop();
    await layer.drained();
  });
  await layer.open();
  await layer.keepHistory();
  const lib = pagesLibrary(t, { library: () => library, layer });
  const get = (rel: string) => readFileSync(path.join(library, rel), 'utf8');
  const marks = new MarkStore({ library: () => library, head: () => layer.head(), wrote: (n) => layer.wrote(n), log: lib.log });
  const ripple = makeRipple({ library: () => library, log: lib.log }, layer, lib.store, marks);
  return { git, library, layer, marks, ripple, put, get, log: lib.log };
}

test('Author-Lines-Are-Suggested: ripple writes the librarian\'s line and suggests on the author\'s, in a list and a table', async (t) => {
  const { git, library, layer, marks, ripple, put, get, log } = await vault(t);
  await layer.around(['lore/Harbour.html', 'lore/Lighthouse.html'], async () => {
    put('lore/Harbour.html', HARBOUR);
    put('lore/Lighthouse.html', note('Lighthouse', LORE, '<p>The keeper lives in the tower.</p>'));
  });
  // the author's own words, in the table and in the list
  put('lore/Harbour.html', HARBOUR.replace('The bell rings twice.', 'The bell rings three times.').replace('never</strong> shut', 'never</strong> ever shut'));
  await layer.commitNow('import-author');
  const who = blameParagraphs(await layer.blame({ page: 'lore/Harbour.html' }));
  assert.deepEqual(who.filter((b) => b.line.who === 'author').map((b) => b.text), ['The gate is never ever shut.', 'Tide', 'The bell rings three times.'], 'the fixture reached its state');
  await ripple.run();
  put('lore/Long Storm.html', STORM);
  put('.neo/changes.jsonl', `${JSON.stringify({ version: 1, at: AT, kind: 'page-imported', page: 'lore/Long Storm.html', src: '/v/x.md' })}\n`);
  await layer.commitNow('import-author');
  await ripple.run();
  const [job] = ripple.overview().jobs;
  assert.ok(job, 'the new note is a job');
  const packet = readFileSync(job.packet, 'utf8');
  assert.match(packet, /The long storm broke the \[\[Harbour\]\] wall/, 'the packet reads the note\'s links as links');
  writeFileSync(job.answer, answer([
    { kind: 'claim', target: 'Harbour', anchor: 'made of timber', text: 'made of stone, says [[Long Storm]]', reason: 'r', quote: 'It was rebuilt in stone' },
    { kind: 'claim', target: 'Harbour', anchor: 'three times', text: 'no more', reason: 'r', quote: 'the bell was lost' },
    { kind: 'claim', target: 'Harbour', anchor: 'ever shut', text: 'shut', reason: 'r', quote: 'the gate was shut' },
    { kind: 'topic', target: 'Lighthouse', line: 'The keeper moved inland after the [[Long Storm]].', reason: 'r', quote: 'the Lighthouse keeper moved inland' },
    { kind: 'mint', title: 'Stone Wall', text: 'The [[Harbour]] wall, rebuilt.', reason: 'r', quote: 'rebuilt in stone' },
  ]));
  await ripple.run();
  const before = get('lore/Harbour.html');
  const outcomes = [];
  for (const p of ripple.overview().proposals) {
    const done = (await ripple.decide(p.id, 'apply')).proposal;
    outcomes.push([p.target, p.anchor ?? '', done.outcome]);
  }
  assert.deepEqual(outcomes, [
    ['Harbour', 'made of timber', 'written'], ['Harbour', 'three times', 'suggested'], ['Harbour', 'ever shut', 'suggested'],
    ['Lighthouse', '', 'written'], ['Stone Wall', '', 'minted'],
  ]);
  assert.equal(get('lore/Harbour.html'), before.replace('made of timber', 'made of stone, says <a href="Long%20Storm.html">Long Storm</a>'), 'Links-Stay-Real, and no other byte changed');
  assert.deepEqual((await marks.list('lore/Harbour.html')).map((m) => [m.kind, m.anchor.exact, m.proposed]), [['substitution', 'three times', 'no more'], ['substitution', 'ever shut', 'shut']]);
  assert.match(get('lore/Lighthouse.html'), /tower\.<\/p>\n<p>The keeper moved inland after the <a href="Long%20Storm\.html">Long Storm<\/a>\.<\/p>\n<\/body>/);
  // a minted page is an ordinary note too, the librarian's by its own properties, with no sidecar
  const minted = get('lore/Stone Wall.html');
  const fm = noteProperties(minted);
  assert.deepEqual([fm['type'], fm['tags']], ['lore', ['needs-gathering']]);
  assert.match(minted, /<p>The <a href="Harbour\.html">Harbour<\/a> wall, rebuilt\.<\/p>/);
  assert.equal(await ownerOf(library, 'lore/Stone Wall.html', log), 'librarian');
  assert.equal(readdirSync(path.join(library, '.neo')).includes('pages'), false, 'no sidecar was made');
  const { stdout } = await git.run(library, ['log', '-1', '--format=%an', '--', 'lore/Stone Wall.html']);
  assert.equal(stdout.trim(), 'Librarian');
});

test('Notes-Say-Whose-They-Are: the properties decide, and an author\'s tree is always the author\'s', async (t) => {
  const { library, put, log } = pagesLibrary(t);
  const metas: Record<string, string> = {
    librarian: LORE, voiced: `${LORE}\n<meta name="provenance.author" content="Ada, librarian">`,
    made: '<meta name="type" content="subject">\n<meta name="provenance.generator" content="a-model">',
    unsaid: '<meta name="type" content="subject">', none: '',
  };
  for (const tree of TREES) for (const [name, meta] of Object.entries(metas)) put(`${tree}/${name}.html`, note(name, meta, '<p>Words.</p>'));
  const mine: string[] = [];
  for (const tree of TREES) for (const name of Object.keys(metas)) if (await ownerOf(library, `${tree}/${name}.html`, log) === 'librarian') mine.push(`${tree}/${name}`);
  assert.deepEqual(mine, TREES.filter((tree) => ['wiki', 'lore', 'projects'].includes(tree)).flatMap((tree) => [`${tree}/librarian`, `${tree}/made`]));
  assert.deepEqual((await librarianInTree(library, 'lore', log)).sort(), ['lore/librarian.html', 'lore/made.html']);
  assert.deepEqual(await librarianInTree(library, 'writing', log), []);
});

test('Every-Tree-Is-Read: the store lists it, links reach it in order, and search groups it', async (t) => {
  const { library, store, put } = pagesLibrary(t);
  for (const tree of TREES) put(`${tree}/deep/${tree} tale.html`, note(`${tree} tale`, '', `<ul><li>A lantern for ${tree}.</li></ul>`));
  put('lore/Shared.html', HARBOUR);
  put('writing/Shared.html', HARBOUR);
  put('_deprecated/Old.html', HARBOUR);
  const pages = await store.list();
  assert.deepEqual([...new Set(pages.map((p) => p.tree))].sort(), [...TREES].sort());
  assert.equal(pages.some((p) => p.id.startsWith('_')), false);
  assert.equal(titleIndex(pages).resolve('Shared')?.id, 'lore/Shared.html', 'a page about a thing before the author\'s own text');
  const found = await new LibraryIndex().search(library, { text: 'lantern', scope: 'pages', open: null, limit: 50, cap: 500 });
  assert.deepEqual(found.groups.flatMap((g) => g.hits.map((h) => ('page' in h ? h.page : ''))).sort(), TREES.map((tree) => `${tree}/deep/${tree} tale.html`).sort());
});

test('Every-Tree-Is-Read: every schema that names a page takes one of any tree, and no other folder', () => {
  const files = [...readdirSync(path.join(root, 'schemas')), ...readdirSync(path.join(root, 'schemas', 'ipc')).map((f) => `ipc/${f}`)].filter((f) => f.endsWith('.json'));
  const patterns = files.flatMap((f) => [...readFileSync(path.join(root, 'schemas', f), 'utf8').matchAll(/"pattern":\s*("(?:[^"\\]|\\.)*")/g)]
    .map((m) => ({ f, pattern: JSON.parse(m[1]!) as string })).filter(({ pattern }) => pattern.includes('wiki')));
  assert.ok(patterns.length >= 10, `the fixture reached its state: ${patterns.length} patterns`);
  for (const { f, pattern } of patterns) {
    const re = new RegExp(pattern, 'u');
    for (const tree of TREES) assert.ok(re.test(`${tree}/People/Harbour.html`), `${f} refuses ${tree}/`);
    for (const no of ['_deprecated/Harbour.html', 'notes/Harbour.html']) assert.ok(!re.test(no), `${f} takes ${no}`);
  }
});

test('Every-Tree-Is-Read: the companion knows a note by the aliases and draft status in its own properties', async (t) => {
  const { library, store, put, log } = pagesLibrary(t);
  put('lore/Harbour.html', HARBOUR);
  put('projects/Whatif Dolphins.html', note('Whatif Dolphins', '<meta name="draft_status" content="pantsing">', '<p>x</p>'));
  const marks = new MarkStore({ library: () => library, log });
  const companion = new Companion({ library: () => library, marks, pages: store, log });
  const after = '<p>Down at the quay, whatif dolphins.</p>';
  assert.deepEqual(await companion.read({ bookId: 'book-a', chId: 'c1', before: '', after }), { added: 2 });
  const bodies = (await marks.chapter('book-a', 'c1')).map((m) => m.thread[0]!.body);
  assert.match(bodies.join('\n'), /\[\[Harbour\|the quay\]\]/);
  assert.match(bodies.join('\n'), /\[\[whatif dolphins\]\]: an offering from the pantsing shelf/);
});

test('a note\'s own properties are judged by the gate, and its author\'s words never are', () => {
  const judged = (text: string) => checkFiles([{ path: 'lore/Harbour.html', text }], { schemeText: () => '{}' }).map((f) => f.message);
  const good = note('Harbour', '<meta name="type" content="lore">\n<meta name="setting" content="vell">', '<p>Any words -- at all.</p>');
  assert.deepEqual(judged(good), []);
  assert.deepEqual(judged(good.replace('name="setting"', 'name="colour"')), ["FM3 unknown key 'colour'", "FM10 'setting' required on lore (or the page is a 'subject')"]);
});

test('Note-Links-Are-Never-Broken: a rename or move is refused while a note links by address, and nothing moves', async (t) => {
  const { store, put, get, has } = pagesLibrary(t);
  put('wiki/Kelp.html', '<p data-block="a1">Weed.</p>');
  put('wiki/Free.html', '<p data-block="b1">Free.</p>');
  put('lore/Harbour.html', HARBOUR);
  const refused = (err: unknown) => err instanceof PageRefused && err.code === 'note';
  for (const link of ['<p><a href="../wiki/Kelp.html#deep">weed</a></p>', '<ul><li><a class="x" href="../wiki/./Kelp.html">weed</a></li></ul>']) {
    put('lore/Links.html', note('Links', '', link));
    for (const to of ['Weed.html', 'Sea/Kelp.html']) await assert.rejects(store.rename('wiki/Kelp.html', to, null), refused, `${link} to ${to}`);
  }
  put('lore/Links.html', note('Links', '<link rel="topic" href="../wiki/Kelp.html">', '<p>None in the text.</p>'));
  await assert.rejects(store.rename('wiki/Kelp.html', 'Weed.html', null), refused, 'a topic is a link too');
  await assert.rejects(store.rename('lore/Harbour.html', 'Port.html', null), refused, 'a note\'s own links are relative to it');
  assert.ok(has('wiki/Kelp.html') && has('lore/Harbour.html'));
  assert.equal(get('lore/Harbour.html'), HARBOUR);
  put('lore/Typed.html', note('Typed', '', '<ul><li>[[Free]] and [[Kelp]]</li></ul>\n<pre>[[Free]]</pre>'));
  assert.equal((await store.rename('wiki/Free.html', 'Freed.html', null)).id, 'wiki/Freed.html', 'a page no note links to by address is still renamed');
  assert.equal(get('lore/Typed.html'), note('Typed', '', '<ul><li>[[Freed]] and [[Kelp]]</li></ul>\n<pre>[[Free]]</pre>'), 'a typed [[link]] in a note\'s list follows it');
});
