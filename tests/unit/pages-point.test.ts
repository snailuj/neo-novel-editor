// Rules for pointing every link that waits for a name at a note there is:
// - All-Of-Them-Lead-There: each link the index counts under the name leads to the note after;
// - Shown-Words-Stay: every link shows what it showed, in the sentence it stood in, and each link
//   to anything else is as it was, byte for byte;
// - Only-Over-What-Was-Read: a note changed at that moment, or that does not write, is left as it
//   is and counted, and the others are done;
// - Undo-Keeps-Typing: undoing gives back the bytes from before, and in a note typed in since
//   only the links;
// - Marks-Stay-On-Shown-Words: a comment or a suggestion on words the reader sees is on those
//   words after, and after the undo, never in a name that is not shown;
// - One-Change-In-The-History: one commit, the author's, beside what was waiting.
// Every name here is made up.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { GitLayer, resolveSettings } from '../../server/history/layer.ts';
import { startPages } from '../../src/hoard/pages/main.ts';
import { anchorAt, anchorPoint, locate } from '../../src/hoard/marks/anchor.ts';
import { noteTexts } from '../../src/hoard/marks/note-places.ts';
import { point } from '../../src/hoard/pages/rewrite.ts';
import { PageStore, type PageChange } from '../../src/hoard/pages/store.ts';
import { readNote } from '../../src/hoard/names/facts.ts';
import type { DeadName } from '../../src/hoard/names/types.ts';
import { diskWriter, type LibraryWriter } from '../../src/hoard/writer.ts';
import { pagesLibrary } from './pages-support.ts';
import { isolateGitConfig, log, tempDir, tempLibrary } from './server/history/git-support.ts';

type T = Parameters<typeof pagesLibrary>[0];
const note = (body: string, head = '') => `<!doctype html>\n<meta charset="utf-8">\n${head}<body>\n${body}\n</body>\n`;
const TOLLS = 'lore/Ferry Tolls.html';

test('each way of writing a link leads to the note and shows what it did', () => {
  const at = 'writing/Act Two.html';
  const to = (html: string) => point(at, html, { name: 'Ferry Toll', to: TOLLS, paths: ['writing/Ferry Toll.html', 'lore/Ferry Toll.html'] });
  const rows: [was: string, now: string][] = [
    ['<p>[[Ferry Toll]]</p>', '<p>[[Ferry Tolls|Ferry Toll]]</p>'],
    ['<p>[[ferry toll]] twice: [[Ferry Toll]]</p>', '<p>[[Ferry Tolls|ferry toll]] twice: [[Ferry Tolls|Ferry Toll]]</p>'],
    ['<p>[[Ferry Toll|the fare]]</p>', '<p>[[Ferry Tolls|the fare]]</p>'],
    ['<p>[[Ferry Toll|]]</p>', '<p>[[Ferry Tolls|Ferry Toll]]</p>'],
    ['<p>[[ Ferry Toll ]]</p>', '<p>[[ Ferry Tolls |Ferry Toll]]</p>'],
    ['<p>[[Ferry Toll#Winter]] [[Ferry Toll^b1|x]]</p>', '<p>[[Ferry Tolls#Winter|Ferry Toll#Winter]] [[Ferry Tolls^b1|x]]</p>'],
    ['<p>[[Ferry Toll.html]] [[lore/Ferry Toll.HTML|x]]</p>', '<p>[[Ferry Tolls|Ferry Toll.html]] [[Ferry Tolls|x]]</p>'],
    ['<p>[[Ferry\n  Toll]]</p>', '<p>[[Ferry Tolls|Ferry\n  Toll]]</p>'],
    ['<p>![[Ferry Toll]]</p>', '<p>![[Ferry Tolls]]</p>'],
    ['<p><a href="Ferry%20Toll.html#Winter">the <b>fare</b></a></p>', '<p><a href="../lore/Ferry%20Tolls.html#Winter">the <b>fare</b></a></p>'],
    // code is words, and so is what stands inside another link
    ['<p><code>[[Ferry Toll]]</code> `[[Ferry Toll]]` <a href="https://example.com/">[[Ferry Toll]]</a></p>', ''],
    ['<pre>[[Ferry Toll]]</pre>', ''],
    ['<p>[[<code> </code>Ferry Toll]] [[<a href="Kelp.html">The</a> Ferry Toll]]</p>', ''],
    ['<p>[[Ferry Tolls]] [[Ferry]] <a href="Ferry.html">x</a></p>', ''],
  ];
  for (const [was, now] of rows) assert.equal(to(note(was)).html, note(now || was), was);
  assert.equal(to('<p>One of NEO\'s own: [[Ferry Toll]].</p>').html, '<p>One of NEO\'s own: [[Ferry Tolls|Ferry Toll]].</p>');
  const head = '<meta name="topics" content="[[Ferry Toll]]">\n<meta name=\'topics\' data-x=\'content="[[Ferry Toll]]"\' content=\'[[Ferry Toll|x]] [[Kelp]]\'>\n<link rel="topic" href="Ferry%20Toll.html">\n<meta name="aliases" content="[[Ferry Toll]]">\n';
  assert.equal(to(note('<p>x</p>', head)).html, note('<p>x</p>', '<meta name="topics" content="[[Ferry Tolls]]">\n<meta name=\'topics\' data-x=\'content="[[Ferry Toll]]"\' content="[[Ferry Tolls|x]] [[Kelp]]">\n<link rel="topic" href="../lore/Ferry%20Tolls.html">\n<meta name="aliases" content="[[Ferry Toll]]">\n'));
  // a name that formatting splits is left, and said
  const split = to(note('<p>[[Ferry <b>Toll</b>]] [[Ferry Toll]]</p>'));
  assert.deepEqual([split.html, split.rewritten, split.skipped], [note('<p>[[Ferry <b>Toll</b>]] [[Ferry Tolls|Ferry Toll]]</p>'), 1, 1]);
  for (const was of ['[[<b>Ferry Toll</b>]]', '[[<b>Ferry Toll</b>|the fare]]', '[[<b>Ferry Toll|the fare</b>]]', '[[ <i>Ferry Toll</i>#Winter]]', '[[Ferry Toll#<i>Winter</i>]]']) {
    const { html, rewritten, skipped } = to(note(`<p>${was}</p>`));
    assert.deepEqual([html, rewritten, skipped], [note(`<p>${was}</p>`), 0, 1], was);
  }
  assert.equal(to(note('<p><b>[[Ferry Toll]]</b> [[Ferry Toll|<b>the fare</b>]]</p>')).html, note('<p><b>[[Ferry Tolls|Ferry Toll]]</b> [[Ferry Tolls|<b>the fare</b>]]</p>'));
  assert.equal(point(at, note('<p>[[Ferry Toll]]</p>'), { name: 'Ferry Toll', to: 'lore/Salt &amp Oar.html', paths: [] }).html, note('<p>[[Salt &amp;amp Oar|Ferry Toll]]</p>'));
});

/** The page channels over a library, as the window calls them. */
function channels(t: T, extra: { writer?: LibraryWriter } = {}) {
  const lib = pagesLibrary(t);
  const handlers = new Map<string, (payload: unknown) => unknown>();
  const host = { handle: (channel: string, fn: (payload: unknown) => unknown) => { handlers.set(channel, fn); }, log: lib.log, paths: { library: () => lib.library } };
  const { store } = startPages(host as unknown as NeoMainHost, undefined, undefined, extra.writer);
  const changes: PageChange[] = [];
  store.onChange((change) => { changes.push(change); });
  const call = async (channel: string, payload?: unknown): Promise<any> => handlers.get(channel)!(payload);
  const dead = async () => ((await call('pages.dead-names')).names as DeadName[]).map((d) => [d.name, d.notes.length]);
  return { ...lib, store, changes, call, dead };
}

test('pointing changes every note that uses the name, undo gives the bytes back, and both are told', async (t) => {
  const { put, get, call, dead, changes } = channels(t);
  const was = {
    'inbox/Quay.html': note('<p>Paid the [[Ferry Toll]].</p>'),
    'lore/Act Two.html': note('<p><a href="Ferry%20Toll.html">fare</a> [[Kelp]]</p>', '<meta name="topics" content="[[Ferry Toll]]">\n'),
    'wiki/Vell.html': '<p>See [[ferry toll]].</p>',
  };
  for (const [id, html] of Object.entries(was)) put(id, html);
  put(TOLLS, note('<p>x</p>'));
  put('lore/Untouched.html', note('<p>[[Kelp]] [[Ferry Tolls]]</p>'));
  assert.deepEqual(await dead(), [['Ferry Toll', 3], ['Kelp', 2]]);

  const done = await call('pages.point', { name: 'Ferry Toll', id: TOLLS });
  assert.deepEqual([done.notes, done.left, typeof done.undo], [3, 0, 'string']);
  assert.deepEqual(await dead(), [['Kelp', 2]]);
  assert.equal(get('inbox/Quay.html'), note('<p>Paid the [[Ferry Tolls|Ferry Toll]].</p>'));
  assert.equal(get('lore/Act Two.html'), note('<p><a href="Ferry%20Tolls.html">fare</a> [[Kelp]]</p>', '<meta name="topics" content="[[Ferry Tolls]]">\n'));
  assert.deepEqual(changes.splice(0).map(({ page, kind, who, before, after }) => [page, kind, who, before === was[page as keyof typeof was], after === get(page)]),
    Object.keys(was).map((id) => [id, 'edit', 'author', true, true]));
  assert.equal((await call('pages.backlinks', { id: TOLLS })).length, 4);

  assert.deepEqual(await call('pages.unpoint', { undo: done.undo }), { notes: 3, left: 0, known: true, recorded: true });
  for (const [id, html] of Object.entries(was)) assert.equal(get(id), html, id);
  assert.equal(changes.length, 3);
  assert.deepEqual(await dead(), [['Ferry Toll', 3], ['Kelp', 2]]);
});

test('undo keeps what was typed since, says which notes it could not put back, and does no harm twice', async (t) => {
  const { put, get, call } = channels(t);
  put(TOLLS, note('<p>x</p>'));
  put('lore/A.html', note('<p>Paid the [[Ferry Toll]].</p>\n<p>Fog.</p>'));
  put('lore/B.html', note('<p>Paid the [[Ferry Toll]].</p>'));
  put('lore/C.html', note('<p>Paid the [[Ferry Toll]].</p>'));
  const { undo } = await call('pages.point', { name: 'Ferry Toll', id: TOLLS });
  const typed = note('<p>Paid the [[Ferry Tolls|Ferry Toll]].</p>\n<p>Fog on the water.</p>');
  assert.deepEqual(await call('pages.write', { id: 'lore/A.html', before: get('lore/A.html'), after: typed }), { ok: true });
  // the link itself was changed, so where it led before is no longer this one's to give back
  put('lore/B.html', note('<p>Paid the [[Ferry Tolls|dues]].</p>'));
  assert.deepEqual(await call('pages.unpoint', { undo }), { notes: 2, left: 1, known: true, recorded: true });
  assert.equal(get('lore/A.html'), note('<p>Paid the [[Ferry Toll]].</p>\n<p>Fog on the water.</p>'));
  assert.equal(get('lore/B.html'), note('<p>Paid the [[Ferry Tolls|dues]].</p>'));
  assert.equal(get('lore/C.html'), note('<p>Paid the [[Ferry Toll]].</p>'));
  assert.deepEqual(await call('pages.unpoint', { undo }), { notes: 0, left: 1, known: true, recorded: true }, 'again');
  assert.equal(get('lore/A.html'), note('<p>Paid the [[Ferry Toll]].</p>\n<p>Fog on the water.</p>'));
  put('lore/B.html', note('<p>Paid the [[Ferry Toll]].</p>'));
  assert.deepEqual(await call('pages.unpoint', { undo }), { notes: 0, left: 0, known: true, recorded: true }, 'one put back by hand is not left');
  assert.deepEqual(await call('pages.unpoint', { undo: 'another' }), { notes: 0, left: 0, known: false, recorded: true });
});

test('the undo can be named by who asks, and a note renamed since is said to be, by its name', async (t) => {
  const { put, get, call, store } = channels(t);
  put(TOLLS, note('<p>x</p>'));
  put('lore/A.html', note('<p>[[Ferry Toll]]</p>'));
  assert.equal((await call('pages.point', { name: 'Ferry Toll', id: TOLLS, undo: 'mine' })).undo, 'mine');
  await store.rename('lore/A.html', 'B.html', null);
  await assert.rejects(call('pages.unpoint', { undo: 'mine' }), { name: 'PageRefused', message: '\u201cA\u201d was renamed, moved or deleted since' });
  assert.equal(get('lore/B.html'), note('<p>[[Ferry Tolls|Ferry Toll]]</p>'));
});

test('each change of links has an undo of its own', async (t) => {
  const { put, get, call } = channels(t);
  put(TOLLS, note('<p>x</p>'));
  put('lore/Kelp Treaty.html', note('<p>x</p>'));
  put('lore/A.html', note('<p>[[Ferry Toll]] and the [[Kelp Treety]].</p>'));
  const tolls = await call('pages.point', { name: 'Ferry Toll', id: TOLLS });
  const kelp = await call('pages.point', { name: 'Kelp Treety', id: 'lore/Kelp Treaty.html' });
  await call('pages.unpoint', { undo: tolls.undo });
  assert.equal(get('lore/A.html'), note('<p>[[Ferry Toll]] and the [[Kelp Treaty|Kelp Treety]].</p>'));
  await call('pages.unpoint', { undo: kelp.undo });
  assert.equal(get('lore/A.html'), note('<p>[[Ferry Toll]] and the [[Kelp Treety]].</p>'));
});

test('a note that changes at that moment or does not write is left and counted, and one that writes is done', async (t) => {
  let how: 'stale' | 'refuse' | 'refuse all' | null = null;
  const typed = note('<p>[[Ferry Toll]] and what was typed.</p>');
  const writer: LibraryWriter = {
    ...diskWriter,
    async write(file, bytes, base) {
      const second = file.endsWith('B.html');
      // typed at that moment, somewhere else
      if (how === 'stale' && second) writeFileSync(file, typed);
      if (how === 'refuse all' || (how === 'refuse' && second)) throw new Error('the disk is full');
      await diskWriter.write(file, bytes, base);
    },
  };
  const { put, get, call, dead, changes, lines } = channels(t, { writer });
  const html = note('<p>[[Ferry Toll]]</p>');
  put(TOLLS, note('<p>x</p>'));
  for (const id of ['A', 'B', 'C']) put(`lore/${id}.html`, html);
  how = 'refuse all';
  await assert.rejects(call('pages.point', { name: 'Ferry Toll', id: TOLLS }), /the disk is full/);
  assert.deepEqual([await dead(), changes.length], [[['Ferry Toll', 3]], 0]);
  for (const kind of ['stale', 'refuse'] as const) {
    how = kind;
    lines.length = 0;
    const done = await call('pages.point', { name: 'Ferry Toll', id: TOLLS });
    assert.deepEqual([done.notes, done.left], [2, 1], kind);
    assert.equal(get('lore/B.html'), kind === 'stale' ? typed : html);
    assert.ok(lines.some((l) => l.level === 'warn' && JSON.stringify(l.data).includes('lore/B.html')), 'the log says which');
    assert.deepEqual(await dead(), [['Ferry Toll', 1]]);
    how = null;
    assert.deepEqual(await call('pages.unpoint', { undo: done.undo }), { notes: 2, left: 0, known: true, recorded: true });
    put('lore/B.html', html);
  }
});

test('nothing is changed for a name that has its note now, and a note that is gone, or that its title does not reach, is refused', async (t) => {
  const { put, get, call, store, library } = channels(t);
  put(TOLLS, note('<p>x</p>'));
  put('sources/Ferry Tolls.html', '<p>x</p>');
  put('lore/A.html', note('<p>[[Ferry Toll]]</p>'));
  for (const id of ['sources/Ferry Tolls.html', 'lore/Nowhere.html']) {
    await assert.rejects(call('pages.point', { name: 'Ferry Toll', id }), { name: 'PageRefused' }, id);
  }
  await store.create('inbox', 'Ferry Toll.html', note('<p>y</p>'));
  assert.deepEqual(await call('pages.point', { name: 'Ferry Toll', id: TOLLS }), { notes: 0, left: 0, undo: null, recorded: true });
  // one made at that moment, which no list has yet
  const uses = new Map([['lore/A.html', []]]);
  assert.deepEqual(await store.point('Ferry Toll', TOLLS, uses), { notes: 0, undo: null, recorded: true });
  assert.equal(get('lore/A.html'), note('<p>[[Ferry Toll]]</p>'));
  assert.equal(readFileSync(path.join(library, 'inbox/Ferry Toll.html'), 'utf8'), note('<p>y</p>'));
  for (const payload of [undefined, {}, { name: 'x' }, { name: '', id: TOLLS }, { name: 'x', id: TOLLS, also: 1 }]) await assert.rejects(call('pages.point', payload), { name: 'TypeError' });
  for (const payload of [undefined, {}, { undo: 3 }]) await assert.rejects(call('pages.unpoint', payload), { name: 'TypeError' });
});

// ---- any note ----------------------------------------------------------------------------

function seeded(seed: number) {
  let a = seed;
  return (n: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296 * n) | 0;
  };
}

/** Pieces of a note: links to the name, links to others, and what only looks like one. */
const PIECES = [
  '[[Ferry Toll]]', '[[ferry toll|the fare]]', '[[Ferry Toll#Stairs]]', '![[Ferry Toll]]', '[[Ferry Toll.html|x &amp; y]]', '[[ Ferry  Toll]]',
  '<a href="Ferry%20Toll.html">the <i>fare</i></a>', '<a href="../wiki/Ferry%20Toll.html">[[Ferry Toll]]</a>', '<a href=\'Ferry Toll.html\'></a>',
  '[[Kelp]]', '[[Kelp|Ferry Toll]]', '[[Ferry Tolls]]', '<a href="Kelp.html">Ferry Toll</a>', '<a href="https://example.com/Ferry%20Toll.html">out</a>',
  '<code>[[Ferry Toll]]</code>', '`[[Ferry Toll]]`', '[[Ferry Toll', 'Ferry Toll]]', '<b>[[Ferry Toll]]</b>', '[[<b>Ferry Toll</b>]]', '[[Ferry <b>Toll</b>]]', '[[Ferry Toll|<em>words</em>]]', '&#91;[Ferry Toll]]',
  ' She paid. ', ' Fog &amp; rain; ', '<br>', '\n', ' ', '&nbsp;',
];
const BLOCKS: ((words: string) => string)[] = [(w) => `<p>${w}</p>`, (w) => `<h2>${w}</h2>`, (w) => `<ul>\n<li>${w}</li>\n</ul>`, (w) => `<table><tr><td>${w}</td><td>x</td></tr></table>`, (w) => `<blockquote><p>${w}</p></blockquote>`, (w) => `<pre>${w}</pre>`];
const HEADS = ['', '<meta name="topics" content="[[Ferry Toll]]">\n', '<meta name="topics" content="[[Kelp]]">\n', '<link rel="topic" href="Ferry%20Toll.html">\n', '<meta name="aliases" content="[[Ferry Toll]]">\n'];

/** Stands for a note shown inside another, which pointing does change. */
const EMBED = '\u0001';
/** A paragraph's letters as a reader sees them, each with its place in the text: a link typed [[Name|words]] shows its words. Worked out the plain way. */
function seenIn(text: string): { letter: string; at: number }[] {
  const out: { letter: string; at: number }[] = [];
  for (let i = 0; i < text.length;) {
    const embed = /^!\[\[[^\][]+\]\]/.exec(text.slice(i))?.[0];
    if (embed) { out.push({ letter: EMBED, at: i }); i += embed.length; continue; }
    const close = text.startsWith('[[', i) ? text.indexOf(']]', i) : -1;
    const inner = close === -1 ? '' : text.slice(i + 2, close);
    if (!inner || inner.includes('[[')) { out.push({ letter: text[i]!, at: i++ }); continue; }
    const words = inner.slice(inner.indexOf('|') + 1);
    const from = close - words.length + words.length - words.trimStart().length;
    for (let k = from; k < from + words.trim().length; k++) out.push({ letter: text[k]!, at: k });
    i = close + 2;
  }
  return out;
}

/** Marks made anywhere on what is seen of `was` are on the same letters as `now` shows them, and nearly always the same copy: links alike in a row can't be told apart. */
function marksStay(was: readonly string[], now: readonly string[], pick: (n: number) => number, about: string, seen: { marks: number; moved: number }): void {
  for (const [pIdx, text] of was.entries()) {
    const [a, b] = [seenIn(text), seenIn(now[pIdx]!)];
    assert.equal(b.map((s) => s.letter).join(''), a.map((s) => s.letter).join(''), about);
    for (let k = 0; k < 6 && a.length; k++) {
      const from = pick(a.length);
      const to = Math.min(a.length - 1, from + pick(12));
      const span = { pIdx, off: a[from]!.at, len: a[to]!.at + 1 - a[from]!.at };
      // a mark over a line's end was never found again, and one over a note shown there goes with that note
      if (a.slice(from, to + 1).some(({ letter }) => letter === '\n' || letter === EMBED)) continue;
      const anchor = anchorAt(was, span);
      const what = `${JSON.stringify(anchor)} in ${about}`;
      const found = locate(now, anchor);
      assert.ok(found, what);
      const there = seenIn(now[found.pIdx]!).filter(({ at }) => at >= found.off && at < found.off + found.len);
      assert.deepEqual([there.map((s) => s.letter).join(''), there[0]?.at, there.at(-1)?.at], [a.slice(from, to + 1).map((s) => s.letter).join(''), found.off, found.off + found.len - 1], what);
      const point = locate(now, anchorPoint(was, { pIdx, off: a[from]!.at }));
      assert.ok(point && seenIn(now[point.pIdx]!).some(({ at }) => at === point.off || at === point.off - 1), `a point before ${from}: ${what}`);
      seen.marks++;
      if (found.pIdx !== pIdx || found.off !== b[from]!.at) seen.moved++;
    }
  }
}

test('in any note the links that wait for the name lead to the note, and nothing else is another', async (t) => {
  const { put, get, call, store } = channels(t);
  put(TOLLS, note('<p>x</p>'));
  const seen = { pointed: 0, left: 0, none: 0 };
  const stay = { marks: 0, moved: 0 };
  for (let seed = 0; seed < 150; seed++) {
    const pick = seeded(seed);
    const some = (list: readonly string[], n: number) => Array.from({ length: n }, () => list[pick(list.length)]!).join('');
    const id = `lore/Any ${seed}.html`;
    const html = note(Array.from({ length: 1 + pick(3) }, () => BLOCKS[pick(BLOCKS.length)]!(some(PIECES, 1 + pick(5)))).join('\n'), some(HEADS, pick(3)));
    put(id, html);
    const before = readNote(id, html).links;
    const waits = (l: { name: string; path: string | null }) => (l.path ? /\/Ferry Toll\.html$/.test(l.path) : /^ferry\s+toll(?:\.html)?$/i.test(l.name) && !/ {2}/.test(l.name));
    const done = await call('pages.point', { name: 'Ferry Toll', id: TOLLS });
    const now = get(id);
    const after = readNote(id, now).links;
    // an embed shows no words of its own, only what it holds
    const same = readNote(id, now.replaceAll('![[Ferry Tolls]]', '![[Ferry Toll]]')).links;
    const words = (links: typeof same) => links.map((l) => (l.kind === 'topic' ? l.kind : [l.kind, l.shown, l.sentence, l.at]));
    assert.deepEqual(words(same), words(before), html);
    for (const [i, l] of before.entries()) {
      if (!waits(l)) assert.deepEqual(same[i], l, html);
      else if (after[i]!.name === l.name) assert.ok(/\[\[(?:Ferry )?<b>/.test(html), `left without a tag in its name: ${html}`);
      else assert.ok(after[i]!.path === TOLLS || after[i]!.name === 'Ferry Tolls', html);
    }
    seen[done.left ? 'left' : done.notes ? 'pointed' : 'none']++;
    assert.equal(done.left, after.some((l) => waits(l)) ? 1 : 0, html);
    marksStay(noteTexts(html), noteTexts(now), pick, html, stay);
    marksStay(noteTexts(now), noteTexts(html), pick, now, stay);
    if (done.undo) await call('pages.unpoint', { undo: done.undo });
    assert.equal(get(id), html);
    await store.write(id, html, note('<p>done</p>'));
  }
  assert.ok(seen.pointed > 50 && seen.left > 5 && seen.none > 10, JSON.stringify(seen));
  assert.ok(stay.marks > 1000 && stay.moved < stay.marks / 50, JSON.stringify(stay));
});

/** A library with a history of its own, opened. */
async function tracked(t: T) {
  isolateGitConfig(t, { name: 'Ada', email: 'ada@example.com' });
  const lib = tempLibrary(t);
  await lib.git.run(lib.library, ['init', '-q']);
  const layer = new GitLayer({
    git: lib.git, library: lib.library, settings: resolveSettings({}, () => {}), attributesFile: path.join(tempDir(t), 'attributes'),
    textconv: { command: `"${process.execPath}" "${fileURLToPath(new URL('../../tools/git/neo-textconv.js', import.meta.url))}"` }, log: () => {},
  });
  t.after(async () => { layer.stop(); await layer.drained(); });
  await layer.open();
  const file = (id: string) => path.join(lib.library, ...id.split('/'));
  const put = (id: string, html: string) => { mkdirSync(path.dirname(file(id)), { recursive: true }); writeFileSync(file(id), html); };
  return { ...lib, layer, file, put };
}

test('links changed that the history does not take are told, with the undo, and so are links put back', async (t) => {
  const { library, layer, file, put } = await tracked(t);
  put(TOLLS, note('<p>x</p>'));
  put('lore/A.html', note('<p>[[Ferry Toll]]</p>'));
  await layer.keepHistory();
  const lock = path.join(library, '.git', 'index.lock');
  // another program takes the history between the notes and their commit
  const writer: LibraryWriter = { ...diskWriter, async write(...args) { await diskWriter.write(...args); writeFileSync(lock, ''); } };
  const told: string[] = [];
  const lines: string[] = [];
  const store = new PageStore({ library: () => library, layer, writer, log: (level) => { lines.push(level); } });
  store.onChange(({ page }) => { told.push(page); });
  const done = await store.point('Ferry Toll', TOLLS, new Map([['lore/A.html', []]]));
  assert.deepEqual([done.notes, done.recorded, typeof done.undo], [1, false, 'string']);
  assert.equal(readFileSync(file('lore/A.html'), 'utf8'), note('<p>[[Ferry Tolls|Ferry Toll]]</p>'));
  assert.deepEqual([told, lines.filter((l) => l === 'error')], [['lore/A.html'], ['error']]);
  rmSync(lock);
  assert.deepEqual(await store.unpoint(done.undo!), { notes: 1, left: 0, known: true, recorded: false });
  assert.equal(readFileSync(file('lore/A.html'), 'utf8'), note('<p>[[Ferry Toll]]</p>'));
  // and with the history taken before any note is written, none is
  await assert.rejects(store.point('Ferry Toll', TOLLS, new Map([['lore/A.html', []]])));
  assert.equal(readFileSync(file('lore/A.html'), 'utf8'), note('<p>[[Ferry Toll]]</p>'));
  rmSync(lock);
});

test('pointing is one commit of the author\'s, beside the words that were waiting, and so is its undo', async (t) => {
  const lib = await tracked(t);
  const { layer, file, put } = lib;
  put(TOLLS, note('<p>x</p>'));
  put('lore/A.html', note('<p>[[Ferry Toll]]</p>'));
  put('lore/B.html', note('<p>[[Ferry Toll]]</p>'));
  await layer.keepHistory();
  const store = new PageStore({ library: () => lib.library, layer, log: () => {} });
  const commits = async () => (await log(lib.git, lib.library, '%an|%s|%(trailers:key=Neo-Checkpoint,valueonly)')).map((l) => l.trim());
  const before = (await commits()).length;
  put('lore/B.html', note('<p>[[Ferry Toll]] and what was typed.</p>'));
  const { undo } = await store.point('Ferry Toll', TOLLS, new Map([['lore/A.html', []], ['lore/B.html', []]]));
  assert.deepEqual((await commits()).slice(0, -before), ['Ada|Links changed to lead to another page|page-links', 'Ada|Writing, before the links to a page change|page-before']);
  const { stdout } = await lib.git.run(lib.library, ['show', '--name-only', '--format=', 'HEAD']);
  assert.deepEqual(stdout.trim().split('\n').sort(), ['lore/A.html', 'lore/B.html']);
  await store.unpoint(undo!);
  assert.equal((await commits()).length, before + 3);
  assert.equal(readFileSync(file('lore/B.html'), 'utf8'), note('<p>[[Ferry Toll]] and what was typed.</p>'));
});
