// Rules for pointing every link that waits for a name at a note there is:
// - All-Of-Them-Lead-There: each link the index counts under the name leads to the note after;
// - Shown-Words-Stay: every link shows what it showed, in the sentence it stood in, and each link
//   to anything else is as it was, byte for byte;
// - Only-Over-What-Was-Read: a note changed at that moment, or that does not write, is left as it
//   is and counted, and the others are done;
// - Undo-Keeps-Typing: undoing gives back the bytes from before, and in a note typed in since
//   only the links;
// - A-Real-Link: a typed link in an ordinary note is an <a> after, round the words it showed, byte
//   for byte; an embed, and a link on one of NEO's own pages, stays typed;
// - Marks-Stay-Or-Wait: a comment or a suggestion on words the reader sees is on those words
//   after, and after the undo; one that has a link's brackets in it may have no place until the
//   undo; and none is ever on other words, so a note where one would be is left and counted;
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
import { reviewSuggestion } from '../../src/hoard/review/rules.ts';
import type { Mark } from '../../src/generated/hoard-marks-v1.js';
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
/** A link from a note in the folder of Ferry Tolls to it. */
const LED = (words: string) => `<a href="Ferry%20Tolls.html">${words}</a>`;

test('each way of writing a link leads to the note and shows what it did', () => {
  const at = 'writing/Act Two.html';
  const to = (html: string) => point(at, html, { name: 'Ferry Toll', to: TOLLS, paths: ['writing/Ferry Toll.html', 'lore/Ferry Toll.html'] });
  const a = (words: string, heading = '') => `<a href="../lore/Ferry%20Tolls.html${heading}">${words}</a>`;
  const rows: [was: string, now: string][] = [
    ['<p>[[Ferry Toll]]</p>', `<p>${a('Ferry Toll')}</p>`],
    ['<p>[[ferry toll]] twice: [[Ferry Toll]]</p>', `<p>${a('ferry toll')} twice: ${a('Ferry Toll')}</p>`],
    ['<p>[[Ferry Toll|the fare]]</p>', `<p>${a('the fare')}</p>`],
    ['<p>[[Ferry Toll|&ldquo;x&rdquo; &#38; <br><em>y</em>]]</p>', `<p>${a('&ldquo;x&rdquo; &#38; <br><em>y</em>')}</p>`],
    ['<td>[[Ferry Toll\\|the fare]]</td>', `<td>${a('the fare')}</td>`],
    // the space at its ends is the sentence's
    ['<p>x[[ Ferry Toll ]]y[[Ferry Toll| the fare ]]</p>', `<p>x ${a('Ferry Toll')} y ${a('the fare')} </p>`],
    ['<p>[[Ferry Toll#Winter]] [[Ferry Toll^b1|x]] [[Ferry Toll#Low &amp; slow|x]]</p>', `<p>${a('Ferry Toll#Winter', '#Winter')} ${a('x', '#%5Eb1')} ${a('x', '#Low%20%26%20slow')}</p>`],
    ['<p>[[Ferry Toll.html]] [[lore/Ferry Toll.HTML|x]]</p>', `<p>${a('Ferry Toll.html')} ${a('x')}</p>`],
    ['<p>[[Ferry &#84;oll]]\n[[Ferry Toll|&#91;x]]</p>', `<p>${a('Ferry &#84;oll')}\n${a('&#91;x')}</p>`],
    ['<p>![[Ferry Toll]]</p>', '<p>![[Ferry Tolls]]</p>'],
    ['<p><a href="Ferry%20Toll.html#Winter">the <b>fare</b></a></p>', '<p><a href="../lore/Ferry%20Tolls.html#Winter">the <b>fare</b></a></p>'],
    // code is words, and so is what stands inside another link
    ['<p><code>[[Ferry Toll]]</code> `[[Ferry Toll]]` <a href="https://example.com/">[[Ferry Toll]]</a></p>', ''],
    ['<pre>[[Ferry Toll]]</pre>', ''],
    ['<p>[[<code> </code>Ferry Toll]] [[<a href="Kelp.html">The</a> Ferry Toll]]</p>', ''],
    ['<p>[[Ferry Tolls]] [[Ferry]] <a href="Ferry.html">x</a></p>', ''],
  ];
  for (const [was, now] of rows) assert.equal(to(note(was)).html, note(now || was), was);
  // on NEO's own pages a rename follows no address
  for (const [was, now] of [
    ['[[Ferry Toll]]', '[[Ferry Tolls|Ferry Toll]]'], ['[[Ferry Toll\\|the fare]]', '[[Ferry Tolls\\|the fare]]'], ['[[Ferry Toll#A &amp; b]]', '[[Ferry Tolls#A &amp; b|Ferry Toll#A &amp; b]]'],
    ['[[Ferry Toll#Winter|x]]', '[[Ferry Tolls#Winter|x]]'], ['[[Ferry Toll|]]', '[[Ferry Tolls|Ferry Toll]]'], ['![[Ferry Toll]]', '![[Ferry Tolls]]'],
  ]) assert.equal(to(`<p>Paid ${was}.</p>`).html, `<p>Paid ${now}.</p>`);
  const head = '<meta name="topics" content="[[Ferry Toll]]">\n<meta name=\'topics\' data-x=\'content="[[Ferry Toll]]"\' content=\'[[Ferry Toll|x]] [[Kelp]]\'>\n<link rel="topic" href="Ferry%20Toll.html">\n<meta name="aliases" content="[[Ferry Toll]]">\n';
  assert.equal(to(note('<p>x</p>', head)).html, note('<p>x</p>', '<meta name="topics" content="[[Ferry Tolls]]">\n<meta name=\'topics\' data-x=\'content="[[Ferry Toll]]"\' content="[[Ferry Tolls|x]] [[Kelp]]">\n<link rel="topic" href="../lore/Ferry%20Tolls.html">\n<meta name="aliases" content="[[Ferry Toll]]">\n'));
  // a name that formatting splits is left, and said
  const split = to(note('<p>[[Ferry <b>Toll</b>|x]] [[Ferry Toll]]</p>'));
  assert.deepEqual([split.html, split.rewritten, split.skipped], [note(`<p>[[Ferry <b>Toll</b>|x]] ${a('Ferry Toll')}</p>`), 1, 1]);
  // and so is one whose words are not whole, or that the editor takes for text
  for (const was of ['[[Ferry <b>Toll</b>]]', '[[<b>Ferry Toll</b>]]', '[[ <i>Ferry Toll</i>#Winter]]', '[[Ferry Toll#<i>Winter</i>]]', '[[<b>Ferry Toll</b>|the fare]]', '[[<b>Ferry Toll|the fare</b>]]', '[[Ferry Toll#<i>Winter</i>|x]]', '[<b>[Ferry Toll]]</b>', '[[Ferry Toll|the <b>fare]]</b>', '[[Ferry Toll|<a id="x"></a>the fare]]', '[[Ferry Toll|the [[fare]]',
    '[[Ferry Toll|]]', '[[Ferry Toll| ]]', '[[Ferry\n  Toll]]', '[[Ferry Toll|the\nfare]]', '![[Ferry\nToll]]', '&#91;[Ferry Toll]]', '[&#x5b;Ferry Toll|x]]', '[[Ferry Toll&#93;]', '[[Ferry Toll]&#93;', '!&#91;[Ferry Toll]]', '[[Ferry Toll|a&#93;]]']) {
    const { html, rewritten, skipped } = to(note(`<p>${was}</p>`));
    assert.deepEqual([html, rewritten, skipped], [note(`<p>${was}</p>`), 0, 1], was);
  }
  // no page of NEO's own shows one that is broken over two lines as a link either
  assert.deepEqual([to('<p>[[Ferry\nToll]]</p>').html, to('<p>[[Ferry\nToll]]</p>').skipped], ['<p>[[Ferry\nToll]]</p>', 1]);
  assert.equal(to(note('<p><b>[[Ferry Toll]]</b> [[Ferry Toll|<b>the fare</b>]]</p>')).html, note(`<p><b>${a('Ferry Toll')}</b> ${a('<b>the fare</b>')}</p>`));
  assert.equal(point(at, note('<p>[[Ferry Toll]]</p>'), { name: 'Ferry Toll', to: 'lore/Salt &amp Oar.html', paths: [] }).html, note('<p><a href="../lore/Salt%20%26amp%20Oar.html">Ferry Toll</a></p>'));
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
  assert.equal(get('inbox/Quay.html'), note('<p>Paid the <a href="../lore/Ferry%20Tolls.html">Ferry Toll</a>.</p>'));
  assert.equal(get('lore/Act Two.html'), note('<p><a href="Ferry%20Tolls.html">fare</a> [[Kelp]]</p>', '<meta name="topics" content="[[Ferry Tolls]]">\n'));
  assert.deepEqual(changes.splice(0).map(({ page, kind, who, before, after }) => [page, kind, who, before === was[page as keyof typeof was], after === get(page)]),
    Object.keys(was).map((id) => [id, 'edit', 'author', true, true]));
  assert.equal(get('wiki/Vell.html'), '<p>See [[Ferry Tolls|ferry toll]].</p>');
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
  const typed = note(`<p>Paid the ${LED('Ferry Toll')}.</p>\n<p>Fog on the water.</p>`);
  assert.deepEqual(await call('pages.write', { id: 'lore/A.html', before: get('lore/A.html'), after: typed }), { ok: true });
  // the link itself was changed, so where it led before is no longer this one's to give back
  put('lore/B.html', note(`<p>Paid the ${LED('dues')}.</p>`));
  assert.deepEqual(await call('pages.unpoint', { undo }), { notes: 2, left: 1, known: true, recorded: true });
  assert.equal(get('lore/A.html'), note('<p>Paid the [[Ferry Toll]].</p>\n<p>Fog on the water.</p>'));
  assert.equal(get('lore/B.html'), note(`<p>Paid the ${LED('dues')}.</p>`));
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
  assert.equal(get('lore/B.html'), note(`<p>${LED('Ferry Toll')}</p>`));
});

test('each change of links has an undo of its own', async (t) => {
  const { put, get, call } = channels(t);
  put(TOLLS, note('<p>x</p>'));
  put('lore/Kelp Treaty.html', note('<p>x</p>'));
  put('lore/A.html', note('<p>[[Ferry Toll]] and the [[Kelp Treety]].</p>'));
  const tolls = await call('pages.point', { name: 'Ferry Toll', id: TOLLS });
  const kelp = await call('pages.point', { name: 'Kelp Treety', id: 'lore/Kelp Treaty.html' });
  await call('pages.unpoint', { undo: tolls.undo });
  assert.equal(get('lore/A.html'), note('<p>[[Ferry Toll]] and the <a href="Kelp%20Treaty.html">Kelp Treety</a>.</p>'));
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

test('a note renamed or moved later takes its pointed links with it, and they are links back to it still', async (t) => {
  const { put, get, call, store } = channels(t);
  put(TOLLS, note('<p>x</p>'));
  put('writing/A.html', note('<h2>Of [[Ferry Toll#Winter]]</h2>\n<p>[[Ferry Toll]]</p>'));
  await call('pages.point', { name: 'Ferry Toll', id: TOLLS });
  await store.rename(TOLLS, 'Coast/Ferry Dues.html', null);
  assert.equal(get('writing/A.html'), note('<h2>Of <a href="../lore/Coast/Ferry%20Dues.html#Winter">Ferry Toll#Winter</a></h2>\n<p><a href="../lore/Coast/Ferry%20Dues.html">Ferry Toll</a></p>'));
  assert.deepEqual((await call('pages.backlinks', { id: 'lore/Coast/Ferry Dues.html' })).map((b: { id: string }) => b.id), ['writing/A.html']);
});

const at = '2026-12-20T09:00:00.000Z';
type Put = (id: string, text: string) => void;
/** Has these marks wait on a note, a comment at each anchor. */
const waiting = (put: Put, id: string, anchors: readonly ReturnType<typeof anchorAt>[]) => put(`.neo/marks/${id}.json`, JSON.stringify({
  version: 1, marks: anchors.map((anchor, i) => ({ id: `m-any${i}`, kind: 'comment', anchor, state: 'open', created: { who: 'author', at }, thread: [], history: [] })),
}));
/** A mark over the nth of some words of a note. */
const markOn = (html: string, words: string, pIdx: number) => {
  const texts = noteTexts(html);
  return anchorAt(texts, { pIdx, off: texts[pIdx]!.indexOf(words), len: words.length });
};
const wordsAt = (html: string, anchor: ReturnType<typeof anchorAt>) => {
  const span = locate(noteTexts(html), anchor);
  return span && [span.pIdx, span.off, noteTexts(html)[span.pIdx]!.slice(span.off, span.off + span.len)];
};

test('a mark over the brackets has no place until the undo, and one on the words changes them and not the link', async (t) => {
  const { put, get, call } = channels(t);
  put(TOLLS, note('<p>x</p>'));
  const was = note('<p>Nobody has settled who at the quay pays the [[Ferry Toll]] at dusk.</p>\n<p>Pay the [[Bell Fee|toll]] at dusk.</p>');
  put('lore/A.html', was);
  const [words, over, sentence] = ['Ferry Toll', '[[Ferry Toll]]', 'pays the [[Ferry Toll]] at'].map((w) => markOn(was, w, 0)) as [ReturnType<typeof markOn>, ReturnType<typeof markOn>, ReturnType<typeof markOn>];
  waiting(put, 'lore/A.html', [words, over, sentence]);
  const { undo } = await call('pages.point', { name: 'Ferry Toll', id: TOLLS });
  const now = get('lore/A.html');
  assert.equal(now, was.replace('[[Ferry Toll]]', LED('Ferry Toll')));
  assert.deepEqual([words, over, sentence].map((a) => wordsAt(now, a)), [[0, 44, 'Ferry Toll'], null, null]);
  const suggestion = { id: 'm-fare', kind: 'substitution', proposed: 'ferry fare', anchor: words, state: 'open', created: { who: 'librarian', at }, thread: [], history: [] } as Mark;
  const review = (mark: Mark) => reviewSuggestion(mark, [mark], noteTexts(now), { get: () => undefined });
  assert.deepEqual(review(suggestion), { verdict: 'accept', place: { pIdx: 0, off: 44, len: 10 }, expected: 'Ferry Toll', text: 'ferry fare' });
  assert.equal(review({ ...suggestion, anchor: over }).verdict, 'flag');
  await call('pages.unpoint', { undo });
  assert.equal(get('lore/A.html'), was);
  assert.deepEqual([words, over, sentence].map((a) => wordsAt(was, a)![2]), ['Ferry Toll', '[[Ferry Toll]]', 'pays the [[Ferry Toll]] at']);
});

test('of lines that read alike, a mark is on its own after pointing and after the undo, or the note is left and says so', async (t) => {
  const { put, get, call, lines } = channels(t);
  put('lore/Salt Taxes.html', note('<p>x</p>'));
  const ways = { typed: (n: string) => `[[${n}|toll]]`, linked: (n: string) => (n === 'Salt Tax' ? '[[Salt Tax|toll]]' : `<a href="${n}.html">toll</a>`) };
  const id = 'lore/A.html';
  const tolls = (way: keyof typeof ways) => note(['Ferry Tolls', 'Harbour Dues', 'Salt Tax', 'Bell Fee', 'Lantern Rate'].map((n) => `<p>Pay the ${ways[way](n)} at dusk.</p>`).join('\n'));
  const point = () => call('pages.point', { name: 'Salt Tax', id: 'lore/Salt Taxes.html' });
  for (const [way, words, moves] of [['typed', 'toll', true], ['typed', '[[Salt Tax|toll]]', false], ['linked', 'toll', false], ['linked', '[[Salt Tax|toll]]', false], ['typed', 'the', false]] as const) {
    const was = tolls(way);
    put(id, was);
    const mark = markOn(was, words, 2);
    waiting(put, id, [mark]);
    lines.length = 0;
    const done = await point();
    assert.deepEqual([done.notes, done.left], moves ? [0, 1] : [1, 0], `${way}, ${words}`);
    assert.equal(lines.some((l) => l.message.includes('a mark would go to other words')), moves);
    const there = wordsAt(get(id), mark);
    if (words.includes('[')) assert.equal(there, null);
    else assert.deepEqual([there![0], there![2]], [2, words]);
    if (done.undo) await call('pages.unpoint', { undo: done.undo });
    assert.equal(get(id), was);
  }
  // on a page where the link stays typed its new name has the marked words in it too, before them
  for (const [before, moves] of [['Pay the ', false], ['Nobody at the quay pays the ', true]] as const) {
    const was = `<p>${before}[[Salt Tax]] at dusk.</p>`;
    put('wiki/B.html', was);
    put(id, note('<p>x</p>'));
    const mark = markOn(was, 'Salt Tax', 0);
    waiting(put, 'wiki/B.html', [mark]);
    const { undo } = await point();
    assert.equal(get('wiki/B.html'), moves ? was : was.replace('[[', '[[Salt Taxes|'));
    assert.deepEqual(wordsAt(get('wiki/B.html'), mark), [0, before.length + (moves ? 2 : 13), 'Salt Tax']);
    if (undo) await call('pages.unpoint', { undo });
    put('wiki/B.html', '<p>x</p>');
  }
  // a comment made on the pointed link, which the undo would send to another line
  put(id, tolls('linked'));
  waiting(put, id, []);
  const { undo } = await point();
  const now = get(id);
  waiting(put, id, [markOn(now, 'toll', 2)]);
  assert.deepEqual(await call('pages.unpoint', { undo }), { notes: 0, left: 1, known: true, recorded: true });
  assert.equal(get(id), now);
  waiting(put, id, []);
  assert.deepEqual(await call('pages.unpoint', { undo }), { notes: 1, left: 0, known: true, recorded: true });
  assert.equal(get(id), tolls('linked'));
  // the same with a link typed since that waits for the name too
  const [paid, typed, plain] = ['<p>[[Salt Tax|toll]] at dusk.</p>', '<p>[[Salt Tax|toll]] at dusk.</p>\n', '<p>[[Kelp|toll]] at dusk.</p>\n<p>toll at dusk.</p>'];
  put(id, note(`${paid}\n${plain}`));
  const since = (await point()).undo;
  const both = get(id).replace('<body>\n', `<body>\n${typed}`);
  put(id, both);
  waiting(put, id, [markOn(both, 'toll', 0)]);
  assert.deepEqual(await call('pages.unpoint', { undo: since }), { notes: 0, left: 1, known: true, recorded: true });
  assert.equal(get(id), both);
  waiting(put, id, []);
  assert.deepEqual(await call('pages.unpoint', { undo: since }), { notes: 1, left: 0, known: true, recorded: true });
  assert.equal(get(id), note(`${typed}${paid}\n${plain}`));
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

/** What reads like a link to the name in a note, and shows as text there: the list may count it, and pointing leaves it. */
const TEXT = ['&#91;[Ferry Toll]]', '[[Ferry\nToll]]', '[[Ferry Toll|the\nfare]]', '[[Ferry Toll|]]'];
/** Pieces of a note: links to the name, links to others, and what only looks like one. */
const PIECES = [
  '[[Ferry Toll]]', '[[ferry toll|the fare]]', '[[Ferry Toll#Stairs]]', '![[Ferry Toll]]', '[[Ferry Toll.html|x &amp; y]]', '[[ Ferry  Toll]]',
  '<a href="Ferry%20Toll.html">the <i>fare</i></a>', '<a href="../wiki/Ferry%20Toll.html">[[Ferry Toll]]</a>', '<a href=\'Ferry Toll.html\'></a>',
  '[[Ferry Toll| x ]]', '[[Ferry Toll|<b>x]]</b>', '[[Kelp]]', '[[Kelp|Ferry Toll]]', '[[Ferry Tolls]]', '<a href="Kelp.html">Ferry Toll</a>', '<a href="https://example.com/Ferry%20Toll.html">out</a>',
  '<code>[[Ferry Toll]]</code>', '`[[Ferry Toll]]`', '[[Ferry Toll', 'Ferry Toll]]', '<b>[[Ferry Toll]]</b>', '[[<b>Ferry Toll</b>]]', '[[Ferry <b>Toll</b>]]', '[[Ferry Toll|<em>words</em>]]', ...TEXT,
  ' She paid. ', ' Fog &amp; rain; ', '<br>', '\n', ' ', '&nbsp;',
];
const BLOCKS: ((words: string) => string)[] = [(w) => `<p>${w}</p>`, (w) => `<h2>${w}</h2>`, (w) => `<ul>\n<li>${w}</li>\n</ul>`, (w) => `<table><tr><td>${w}</td><td>x</td></tr></table>`, (w) => `<blockquote><p>${w}</p></blockquote>`, (w) => `<pre>${w}</pre>`];
/** Lines that read alike and lead to different notes, where a mark is most easily taken for one on another. */
const ALIKE = ['[[Ferry Toll|toll]]', '[[Ferry Toll|toll]]', '[[Kelp|toll]]', '<a href="Kelp.html">toll</a>', 'toll'].map((toll) => `<p>${toll} at dusk.</p>`);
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
    for (let k = i + 2 + inner.indexOf('|') + 1; k < close; k++) out.push({ letter: text[k]!, at: k });
    i = close + 2;
  }
  // a page shows no space at either end of a paragraph
  const shown = out.map(({ letter }) => /\S/.test(letter));
  return out.slice(shown.indexOf(true), shown.lastIndexOf(true) + 1);
}

interface Made { pIdx: number; from: number; to: number; anchor: ReturnType<typeof anchorAt> }
/** Marks and points anywhere on what is seen of a note: letters `from` to `to` of a paragraph. */
function marksIn(texts: readonly string[], pick: (n: number) => number): Made[] {
  const pIdx = pick(texts.length);
  const seen = seenIn(texts[pIdx] ?? '');
  if (!seen.length) return [];
  const from = pick(seen.length);
  const to = Math.min(seen.length - 1, from + pick(12));
  // a mark over a line's end was never found again, and one over a note shown there goes with that note
  if (seen.slice(from, to + 1).some(({ letter }) => letter === '\n' || letter === EMBED)) return [];
  const [off, last] = [seen[from]!.at, seen[to]!.at];
  return [
    { pIdx, from, to: to + 1, anchor: anchorAt(texts, { pIdx, off, len: last + 1 - off }) },
    { pIdx, from, to: from, anchor: anchorPoint(texts, { pIdx, off }) },
  ];
}

/** Each mark is on the letters it was made on, or has no place, which only a point or one with a bracket in it, before or now, may come to. Gives how many have none. */
function marksStay(made: readonly Made[], now: readonly string[], about: string): number {
  return made.filter(({ pIdx, from, to, anchor }) => {
    const found = locate(now, anchor);
    const what = `${JSON.stringify(anchor)} in ${about}`;
    if (!found) {
      const there = seenIn(now[pIdx]!);
      assert.ok(from === to || anchor.exact.includes('[[') || anchor.exact.includes(']]') || there[to - 1]!.at - there[from]!.at > to - 1 - from, what);
      return true;
    }
    const seen = seenIn(now[found.pIdx]!);
    const before = (off: number) => seen.filter((s) => s.at < off).length;
    assert.deepEqual([found.pIdx, before(found.off), before(found.off + found.len)], [pIdx, from, to], what);
    return false;
  }).length;
}

const waits = (l: { name: string; path: string | null }) => (l.path ? /\/Ferry Toll\.html$/.test(l.path) : /^ferry\s+toll(?:\.html)?$/i.test(l.name) && !/ {2}/.test(l.name));
/** Each link that waited leads to the note, unless something was in its way; every other, and every word seen, is as it was. Gives whether one waits still. */
function linksLead(id: string, html: string, now: string, strays: boolean): boolean {
  const [before, after] = [html, now].map((text) => readNote(id, text).links) as [ReturnType<typeof readNote>['links'], ReturnType<typeof readNote>['links']];
  // an embed shows no words of its own, only what it holds
  const same = readNote(id, now.replaceAll('![[Ferry Tolls]]', '![[Ferry Toll]]')).links;
  // the space at a link's ends is the sentence's now, as the editor shows it
  const words = (links: typeof same) => links.map((l) => (l.kind === 'topic' ? l.kind : [l.shown, l.sentence!.replace(/\s/g, ''), l.sentence!.slice(...l.at!)]));
  assert.deepEqual(words(same), words(before), html);
  const letters = (text: string) => noteTexts(text).map((p) => seenIn(p).map((s) => s.letter).join(''));
  assert.deepEqual(letters(now), letters(html), html);
  for (const piece of TEXT) assert.equal(now.split(piece).length, html.split(piece).length, `text that was pointed: ${html}`);
  for (const [i, l] of before.entries()) {
    if (!waits(l)) assert.deepEqual([same[i]!.kind, same[i]!.name, same[i]!.path], [l.kind, l.name, l.path], html);
    else if (after[i]!.name === l.name) assert.ok(strays || /\[\[(?:Ferry )?<b>|<b>x\]\]/.test(html) || TEXT.some((piece) => html.includes(piece)), `left with nothing in the way: ${html}`);
    else assert.ok(after[i]!.path === TOLLS || after[i]!.name === 'Ferry Tolls', html);
  }
  return after.some(waits);
}

type Pick = (n: number) => number;
const some = (pick: Pick, list: readonly string[], n: number) => Array.from({ length: n }, () => list[pick(list.length)]!).join('');
/** A note of any blocks, or of lines that read alike. */
const anyNote = (pick: Pick) => (pick(4) === 0
  ? note(Array.from({ length: 1 + pick(4) }, () => some(pick, ALIKE, 1)).join('\n'))
  : note(Array.from({ length: 1 + pick(3) }, () => BLOCKS[pick(BLOCKS.length)]!(some(pick, PIECES, 1 + pick(5)))).join('\n'), some(pick, HEADS, pick(3))));

/** A line to type in a note: any, or one like those there. */
function lineFor(lines: readonly string[], pick: Pick): string {
  const like = lines.filter((line) => /^<(p|h2)>.*<\/\1>$/.test(line));
  if (like.length && like.every((one) => ALIKE.includes(one))) return some(pick, ALIKE, 1);
  return pick(3) && like.length ? some(pick, like, 1) : `<p>${some(pick, PIECES, 1)}${some(pick, PIECES.slice(0, 6), 1)}</p>`;
}

/** A note before it was pointed and after, with the same new lines typed in both. */
function typedSince(html: string, pointed: string, pick: Pick): [was: string, now: string] {
  const [was, now] = [html, pointed].map((text) => text.split('\n')) as [string[], string[]];
  assert.equal(now.length, was.length, 'pointing parts no line');
  // between two lines that each open a block, or before the end
  const places = was.flatMap((line, i) => (/^<(?:p|h2|ul|table|blockquote|pre|\/body)>/.test(line) ? [i] : []));
  for (let n = 1 + pick(3); n > 0; n--) {
    const at = places[pick(places.length)]!;
    const line = lineFor(was, pick);
    for (const text of [was, now]) text.splice(at, 0, line);
    places.forEach((place, i) => { if (place >= at) places[i] = place + 1; });
  }
  return [was.join('\n'), now.join('\n')];
}

/** The two ways a change of links is undone, with marks made since. */
function undoing({ put, get, call }: ReturnType<typeof channels>, seen: Record<'marks' | 'undoKept' | 'noPlace' | 'typed' | 'typedKept' | 'typedLeft', number>) {
  /** Marks made since stay through the undo, or it waits for them. */
  const undoes = async (undo: string, id: string, made: Made[], pick: Pick) => {
    const now = get(id);
    const since = marksIn(noteTexts(now), pick);
    seen.marks += since.length;
    waiting(put, id, [...made, ...since].map((m) => m.anchor));
    if ((await call('pages.unpoint', { undo })).left) {
      assert.equal(get(id), now);
      seen.undoKept++;
      waiting(put, id, made.map((m) => m.anchor));
      await call('pages.unpoint', { undo });
    } else seen.noPlace += marksStay(since, noteTexts(get(id)), now);
  };
  /** The same with lines typed since, new ones and ones like those there: the undo changes the links that were pointed and nothing else. */
  const undoesTyped = async (undo: string, id: string, html: string, pick: Pick) => {
    const [back, typed] = typedSince(html, get(id), pick);
    put(id, typed);
    const since = Array.from({ length: 4 }, () => marksIn(noteTexts(typed), pick)).flat();
    waiting(put, id, since.map((m) => m.anchor));
    seen.typed++;
    if ((await call('pages.unpoint', { undo })).left) {
      assert.equal(get(id), typed);
      waiting(put, id, []);
      if ((await call('pages.unpoint', { undo })).left) { assert.equal(get(id), typed); seen.typedLeft++; } else { assert.equal(get(id), back); seen.typedKept++; }
    } else {
      assert.equal(get(id), back);
      marksStay(since, noteTexts(back), typed);
    }
    waiting(put, id, []);
    put(id, html);
  };
  return { undoes, undoesTyped };
}

/** How many notes are made up; more with POINT_SEEDS. */
const SEEDS = Number(process.env['POINT_SEEDS'] ?? 800);

test('in any note the links that wait for the name lead to the note, nothing else is another, and no mark goes to other words', async (t) => {
  const lib = channels(t);
  const { put, get, call, store, lines } = lib;
  put(TOLLS, note('<p>x</p>'));
  const seen = { pointed: 0, left: 0, none: 0, marks: 0, noPlace: 0, kept: 0, undoKept: 0, typed: 0, typedKept: 0, typedLeft: 0 };
  const { undoes, undoesTyped } = undoing(lib, seen);
  // and one where a link stands in brackets that show none
  for (const seed of [...Array(SEEDS).keys(), 20849]) {
    const pick = seeded(seed);
    const id = `lore/Any ${seed % 50}.html`;
    const html = anyNote(pick);
    put(id, html);
    const made = marksIn(noteTexts(html), pick);
    waiting(put, id, made.map((m) => m.anchor));
    lines.length = 0;
    const done = await call('pages.point', { name: 'Ferry Toll', id: TOLLS });
    const strays = lines.some((l) => l.message.includes('a mark would go to other words'));
    const now = get(id);
    if (strays) { assert.equal(now, html); seen.kept++; }
    const still = linksLead(id, html, now, strays);
    seen[done.left ? 'left' : done.notes ? 'pointed' : 'none']++;
    assert.equal(done.left, still ? 1 : 0, html);
    seen.noPlace += marksStay(made, noteTexts(now), html);
    if (done.undo && seed % 2) await undoesTyped(done.undo, id, html, pick);
    else if (done.undo) await undoes(done.undo, id, made, pick);
    assert.equal(get(id), html);
    assert.equal(marksStay(made, noteTexts(html), html), 0);
    seen.marks += made.length;
    await store.write(id, html, note('<p>done</p>'));
  }
  t.diagnostic(JSON.stringify(seen));
  const least = { pointed: 100, left: 20, none: 30, marks: 600, noPlace: 5, kept: 3, undoKept: 3, typed: 100, typedKept: 3 };
  for (const [what, n] of Object.entries(least)) assert.ok(seen[what as keyof typeof least] > n, what);
  const most = [[seen.noPlace, seen.marks / 4], [seen.kept, SEEDS / 8], [seen.undoKept, SEEDS / 16], [seen.typedKept + seen.typedLeft, seen.typed / 2]];
  for (const [n, top] of most) assert.ok(n! < top!, JSON.stringify(seen));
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
  assert.equal(readFileSync(file('lore/A.html'), 'utf8'), note(`<p>${LED('Ferry Toll')}</p>`));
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
