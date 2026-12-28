// Rules for the words of a link when the writer renames the note it leads to:
// - Links-Still-Lead: every link to the note leads to it under its new name;
// - Name-Words-Follow: words that are exactly the old title read as the new one, and words that
//   are exactly its short name (the title without its closing bracket) as the new short name;
// - Other-Bytes-Stay: nothing else in any file changes but addresses, typed targets and the
//   note's own <title>.
// The librarian's renames keep every word. Titles, addresses and expected words are written
// out by hand. Page names here are made up.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { GitLayer, resolveSettings } from '../../server/history/layer.ts';
import { findingWords } from '../../src/hoard/companion/finding.ts';
import type { WikiPage } from '../../src/hoard/companion/mentions.ts';
import { pathFrom } from '../../src/librarian/html-note.ts';
import { applyToText } from '../../src/hoard/pages/rewrite.ts';
import { PageStore } from '../../src/hoard/pages/store.ts';
import { diskWriter, type LibraryWriter } from '../../src/hoard/writer.ts';
import { pagesLibrary } from './pages-support.ts';
import { isolateGitConfig, log, tempDir, tempLibrary } from './server/history/git-support.ts';

/** mulberry32: the same notes on every run. */
function seeded(seed: number) {
  let a = seed;
  return (n: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296 * n) | 0;
  };
}

interface Name { title: string; short: string }
const named = (title: string, short = title): Name => ({ title, short });

/** Old and new names, as a writer might rename one to the other. */
const RENAMES: [was: Name, is: Name][] = [
  [named('Lantern Guild (Tidewake)', 'Lantern Guild'), named('Candle House (Tidewake)', 'Candle House')],
  [named('Lantern Guild (Tidewake)', 'Lantern Guild'), named('Candle House')],
  [named('Harbour'), named('Salt & Stars (Marsh)', 'Salt & Stars')],
  [named('Harbour'), named('Quay Nine')],
  [named("Marel's Oar & Co"), named('Ferry')],
  [named('Ferry'), named('ferry')],
  [named('Reed Boat'), named('Reed Boat')], // a move only
];

/** The text of a title as a file holds it. */
const inHtml = (s: string) => s.replaceAll('&', '&amp;');
const inAddress = (from: string, id: string) => path.posix.relative(path.posix.dirname(from), id).split('/').map(encodeURIComponent).join('/');

/** A link in a file: how it is written before, how it must read after, and after the rename back. */
interface Link {
  before: string;
  after: string;
  back: string;
  /** Where its address leads afterwards; null for a typed link. */
  leads: string | null;
  /** Whether the rename's count takes it in. */
  counted: boolean;
}

type Kind = 'typed' | 'anchor' | 'bare' | 'other' | 'backtick' | 'code' | 'a' | 'a-other' | 'a-code';

interface Ids { from: string; to: string; other: string }

/** The words a link to the note can show, and what they must become: [before, after, after the rename back]. */
function wordings(was: Name, is: Name): [before: string, after: string, back: string][] {
  const moveOnly = was.title === is.title;
  const short: [string, string, string] = [inHtml(was.short), inHtml(is.short), inHtml(was.short)];
  // where a title is its own short name, the words are read as the short name
  const lostBracket = is.title === is.short && was.title !== was.short;
  const full: [string, string, string] = was.title === was.short ? short
    : [inHtml(was.title), inHtml(is.title), inHtml(lostBracket ? was.short : was.title)];
  const kept = [
    'the guild', inHtml(was.title.toUpperCase()), `${inHtml(was.short)}s`, ` ${inHtml(was.short)}`, `${inHtml(was.short)}&nbsp;`,
    `<b>${inHtml(was.short)}</b>`, `<em>${inHtml(was.short)}</em> hall`, `${inHtml(was.short)}<br>`, `<!-- c -->${inHtml(was.short)}`,
  ].map((w): [string, string, string] => [w, w, w]);
  return moveOnly ? [short, ...kept] : [short, full, short, full, ...kept];
}

/** One link to put in the file `at`; `inNote` when the file is an ordinary HTML note, whose addresses are links. */
function link(pick: (n: number) => number, at: string, inNote: boolean, was: Name, is: Name, ids: Ids): Link & { kind: Kind } {
  // chosen once the kind of link is
  let [w, after, back] = ['', '', ''];
  const renamed = was.title !== is.title;
  const self = at === ids.from;
  const here = self ? ids.to : at;
  const address = (from: string, id: string) => inHtml(inAddress(from, id));
  const a = (from: string, id: string, shown: string) => `<a href="${address(from, id)}">${shown}</a>`;
  const typed = (target: string, shown: string) => `[[${target}|${shown}]]`;
  const [oldT, newT] = [inHtml(was.title), inHtml(is.title)];
  const other = 'Beacon';
  const kinds: [Kind, () => Link][] = [
    ['typed', () => ({ before: typed(oldT, w), after: typed(newT, after), back: typed(oldT, back), leads: null, counted: renamed })],
    ['anchor', () => ({ before: typed(`${oldT}#Stairs`, w), after: typed(`${newT}#Stairs`, after), back: typed(`${oldT}#Stairs`, back), leads: null, counted: renamed })],
    ['bare', () => ({ before: `[[${oldT}]]`, after: `[[${newT}]]`, back: `[[${oldT}]]`, leads: null, counted: renamed })],
    // another note, and code, keep their words
    ['other', () => { const s = typed(other, w); return { before: s, after: s, back: s, leads: null, counted: false }; }],
    ['backtick', () => { const s = `\`${typed(oldT, w)}\``; return { before: s, after: s, back: s, leads: null, counted: false }; }],
    ['code', () => ({ before: `<code>${typed(oldT, w)}</code>`, after: `<code>${typed(newT, w)}</code>`, back: `<code>${typed(oldT, w)}</code>`, leads: null, counted: renamed })],
  ];
  if (inNote) {
    // the note's own addresses follow it without being counted
    const lead = (): Link => ({ before: a(at, ids.from, w), after: a(here, ids.to, after), back: a(at, ids.from, back), leads: ids.to, counted: !self });
    kinds.push(['a', lead], ['a', lead], ['a', lead], ['a', lead],
      ['a-other', () => ({ before: a(at, ids.other, w), after: a(here, ids.other, w), back: a(at, ids.other, w), leads: ids.other, counted: false })],
      ['a-code', () => ({ before: `<code>${a(at, ids.from, w)}</code>`, after: `<code>${a(here, ids.to, w)}</code>`, back: `<code>${a(at, ids.from, w)}</code>`, leads: ids.to, counted: !self })]);
  }
  const [kind, make] = kinds[pick(kinds.length)]!;
  // a comment in a typed link parts its block, so nothing is read as a link there
  const words = wordings(was, is).filter(([shown]) => (kind === 'a' || kind.startsWith('a-')) || !shown.includes('<!--'));
  [w, after, back] = words[pick(words.length)]!;
  return { kind, ...make() };
}

const note = (title: string, body: string) => `<!doctype html>\n<title>${inHtml(title)}</title>\n<body>\n${body}\n</body>\n`;

/** Every address in a file as the file it leads to. */
const addresses = (at: string, html: string) => [...html.matchAll(/<a href="([^"]*)">/g)].map((m) => pathFrom(at, decodeURIComponent(m[1]!.replaceAll('&amp;', '&'))));
const bare = (html: string) => html.replace(/<a href="[^"]*">/g, '<a>');

function library(seed: number) {
  const pick = seeded(seed);
  const [was, is] = RENAMES[seed % RENAMES.length]!;
  const moved = was.title === is.title || pick(2) === 0;
  const from = `lore/${was.title}.html`;
  const to = moved ? `lore/Deep/${is.title}.html` : `lore/${is.title}.html`;
  const ids: Ids = { from, to, other: 'projects/Beacon.html' };
  const newPath = to.slice('lore/'.length);
  const files = new Map<string, { id: string; links: ReturnType<typeof link>[]; wrap: (body: string) => string }>();
  const add = (at: string, inNote: boolean) => {
    const links = Array.from({ length: 1 + pick(6) }, () => link(pick, at, inNote, was, is, ids));
    const wrap = inNote ? (body: string) => note(at.slice(at.lastIndexOf('/') + 1, -5), body) : (body: string) => body;
    files.set(at, { id: at === from ? to : at, links, wrap });
  };
  for (const at of [from, 'INDEX.html', 'lore/People/Ada.html', 'projects/Tide Table.html']) add(at, true);
  for (const at of ['wiki/Kelp.html', 'book-fox-1/chapters/c1.html']) add(at, false);
  return { was, is, from, to, newPath, ids, files };
}

type Side = 'before' | 'after' | 'back';
type File = ReturnType<typeof library>['files'] extends Map<string, infer F> ? F : never;
const written = (file: File, side: Side) => file.wrap(file.links.map((l) => `<p>So ${l[side]} then.</p>`).join('\n'));

for (let seed = 1; seed <= 140; seed++) {
  test(`Name-Words-Follow and Other-Bytes-Stay: library ${seed}`, async (t) => {
    const lib = library(seed);
    const { store, put, get } = pagesLibrary(t);
    put(lib.ids.other, note('Beacon', '<p>Another note.</p>'));
    for (const [at, file] of lib.files) put(at, written(file, 'before'));

    const done = await store.rename(lib.from, lib.newPath, null);

    let changed = 0;
    for (const [at, file] of lib.files) {
      // the renamed note's <title> follows its file's name
      const want = written(at === lib.from ? { ...file, wrap: (body) => note(lib.is.title, body) } : file, 'after');
      assert.equal(bare(get(file.id)), bare(want), `the words and other bytes of ${at}`);
      assert.deepEqual(addresses(file.id, get(file.id)), addresses(file.id, want), `the addresses of ${at}`);
      changed += file.links.filter((l) => l.counted).length;
    }
    assert.equal(done.rewrittenLinks, changed, 'the count of changed links');

    await store.rename(lib.to, lib.from.slice('lore/'.length), null);
    for (const [at, file] of lib.files) assert.equal(bare(get(at)), bare(written(file, 'back')), `renamed back: ${at}`);
  });
}

test('the random libraries hold every kind of link, with words that change and words that stay', () => {
  const seen = new Set<string>();
  for (let seed = 1; seed <= 140; seed++) {
    for (const { links } of library(seed).files.values()) {
      for (const l of links) {
        const words = (s: string) => s.replace(/^[^|>]*[|>]/, '');
        seen.add(`${l.kind} ${words(l.before) === words(l.after) ? 'kept' : 'changed'}`);
      }
    }
  }
  const both = ['typed', 'anchor', 'a'].flatMap((k) => [`${k} kept`, `${k} changed`]);
  for (const want of [...both, 'other kept', 'backtick kept', 'code kept', 'a-other kept', 'a-code kept']) assert.ok(seen.has(want), want);
});

/** A note, a chapter and a wiki page that each name `lore/Harbour.html`, in words that are its name. */
const NAMING: Record<string, string> = {
  'lore/Harbour.html': note('Harbour', '<p>I am <a href="Harbour.html">Harbour</a>.</p>'),
  'lore/Bay.html': note('Bay', '<p>Past <a href="Harbour.html">Harbour</a> and [[Harbour|Harbour]].</p>'),
  'wiki/Kelp.html': '<p>[[Harbour|Harbour]]</p>',
  'book-fox-1/chapters/c1.html': '<p>Down to [[Harbour|Harbour]] at [[Harbour|<b>Harbour</b>]].</p><p>[[Harbour|the port]] [[Harbour#Docks|Harbour]]</p>',
};
const fill = (put: (rel: string, text: string) => void) => { for (const [rel, text] of Object.entries(NAMING)) put(rel, text); };
const rename = (store: PageStore, who?: 'author' | 'librarian') => store.rename('lore/Harbour.html', 'Quay.html', null, who);

test('words stay in an embed, on a root or web address, in a preformatted block and in code', async (t) => {
  const { store, put, get } = pagesLibrary(t);
  fill(put);
  const body = (to: string) => [
    `<p>![[${to}|Harbour]]</p>`,
    '<p><a href="/lore/Harbour.html">Harbour</a> <a href="https://example.org/Harbour.html">Harbour</a></p>',
    `<pre><a href="lore/${to}.html">Harbour</a></pre>`,
    // a stray end tag opens nothing
    `<p></code> <code><a href="lore/${to}.html">Harbour</a></code></p>`,
  ].join('\n');
  put('INDEX.html', note('Index', body('Harbour')));
  await rename(store);
  assert.equal(get('INDEX.html'), note('Index', body('Quay')));
});

test('words follow through a #place, after code has closed and beside a table\'s escaped pipe, and only an href is an address', async (t) => {
  const { store, put, get } = pagesLibrary(t);
  put('lore/Harbour.html', note('Harbour', '<p>x</p>'));
  const body = (name: string) => [
    `<p><a href="${name}.html#Docks">${name}</a></p>`,
    `<p><code>x</code> [[${name}|${name}]]</p>`,
    `<table><tr><td>[[${name}\\|${name}]]</td></tr></table>`,
    `<p><a title="${name}.html" href="Beacon.html">Harbour</a></p>`,
  ].join('\n');
  put('lore/Bay.html', note('Bay', body('Harbour')));
  await rename(store);
  assert.equal(get('lore/Bay.html'), note('Bay', body('Quay').replace('title="Quay.html"', 'title="Harbour.html"')));
});

test('a rename of case alone rewords a link already typed with the new case', async (t) => {
  const { store, put, get } = pagesLibrary(t);
  put('lore/Ferry.html', note('Ferry', '<p>x</p>'));
  put('wiki/Kelp.html', '<p>[[ferry|Ferry]] and [[ferry|the boat]]</p>');
  const done = await store.rename('lore/Ferry.html', 'ferry.html', null);
  assert.equal(get('wiki/Kelp.html'), '<p>[[ferry|ferry]] and [[ferry|the boat]]</p>');
  assert.equal(done.rewrittenLinks, 1);
});

test('the name is matched however its accents are composed, and a move alone rewrites no word', async (t) => {
  const [apart, joined] = ['Cafe\u0301', 'Caf\u00e9'];
  const { store, put, get } = pagesLibrary(t);
  const bay = (folder: string, name: string, words: string) => note('Bay', `<p><a href="${folder}${name}.html">${words}</a></p>`);
  put(`lore/${apart}.html`, note(apart, '<p>x</p>'));
  put('lore/Bay.html', bay('', encodeURIComponent(apart), joined));
  await store.rename(`lore/${apart}.html`, `Deep/${apart}.html`, null);
  assert.equal(get('lore/Bay.html').match(/>([^<]*)<\/a>/)![1], joined, 'a move keeps the words byte for byte');
  await store.rename(`lore/Deep/${apart}.html`, 'Deep/Tavern.html', null);
  assert.equal(get('lore/Bay.html'), bay('Deep/', 'Tavern', 'Tavern'));
});

test('the librarian\'s rename keeps every word', async (t) => {
  const { store, put, get } = pagesLibrary(t);
  fill(put);
  await rename(store, 'librarian');
  assert.equal(get('lore/Bay.html'), note('Bay', '<p>Past <a href="Quay.html">Harbour</a> and [[Quay|Harbour]].</p>'));
  assert.equal(get('lore/Quay.html'), note('Quay', '<p>I am <a href="Quay.html">Harbour</a>.</p>'));
  assert.equal(get('wiki/Kelp.html'), '<p>[[Quay|Harbour]]</p>');
});

for (const who of ['author', 'librarian'] as const) {
  test(`a rename stopped part way is finished as its asker would have it: ${who}`, async (t) => {
    const whole = pagesLibrary(t);
    fill(whole.put);
    await rename(whole.store, who);
    let stop = true;
    const half = pagesLibrary(t, { onStep: (step) => { if (stop && step === 'rewrite') throw new Error('stopped'); } });
    fill(half.put);
    await assert.rejects(rename(half.store, who), /stopped/);
    stop = false;
    await half.store.recover(null);
    for (const rel of ['lore/Quay.html', 'lore/Bay.html', 'wiki/Kelp.html', 'book-fox-1/chapters/c1.html']) assert.equal(half.get(rel), whole.get(rel), rel);
    assert.equal(half.get('wiki/Kelp.html'), who === 'author' ? '<p>[[Quay|Quay]]</p>' : '<p>[[Quay|Harbour]]</p>');
  });
}

// An-Interrupted-Rename-Ends-The-Same: wherever a rename is cut short, running it again leaves the
// bytes that one left alone does. The names are chosen so that one rename's new words are its old ones.
const [GUILD, OLD] = ['Guild (Tidewake)', 'Guild (Tidewake) (old)'];
for (const [was, now, folder, reads] of [
  [GUILD, OLD, '', [OLD, GUILD]], [OLD, GUILD, '', [GUILD, 'Guild']], [OLD, GUILD, 'Deep/', [GUILD, 'Guild']],
  [GUILD, 'Guild (Saltmarsh)', '', ['Guild (Saltmarsh)', 'Guild']], ['Guild', GUILD, '', ['Guild', 'Guild']],
] as const) {
  test(`cut short before any one write or move, a rename run again ends the same: ${was} to ${folder}${now}`, async (t) => {
    const link = (at: string, words: string) => `<a href="${at}${encodeURIComponent(was)}.html">${words}</a>`;
    const words = [was, was.replace(/ \([^()]*\)$/, ''), 'the guild'];
    const lines = (at: string) => `<p>${words.map((w) => `${link(at, w)} [[${was}|${w}]]`).join(' ')}</p>`;
    const files = { [`lore/${was}.html`]: note(was, lines('')), 'lore/Bay.html': note('Bay', lines('')), 'wiki/Kelp.html': `<p>[[${was}|${was}]]</p>` };
    const ends = [`lore/${folder}${now}.html`, 'lore/Bay.html', 'wiki/Kelp.html'];
    const go = (store: PageStore) => store.rename(`lore/${was}.html`, `${folder}${now}.html`, null);
    let [left, cut] = [Infinity, false];
    const step = () => { if (--left < 0) { cut = true; throw new Error('stopped'); } };
    const writer: LibraryWriter = {
      write: (...a) => { step(); return diskWriter.write(...a); },
      move: (...a) => { step(); return diskWriter.move(...a); },
      remove: (...a) => { step(); return diskWriter.remove(...a); },
    };
    const lib = () => {
      const made = pagesLibrary(t, { writer });
      for (const [rel, text] of Object.entries(files)) made.put(rel, text);
      return made;
    };
    const whole = lib();
    await go(whole.store);
    for (const at of ends.slice(0, 2)) assert.deepEqual([...whole.get(at).matchAll(/>([^<]*)<\/a>/g)].map((m) => m[1]), [...reads, 'the guild'], `the words of the links in ${at}`);
    let cuts = 0;
    for (; ; cuts++) {
      const half = lib();
      [left, cut] = [cuts, false];
      await go(half.store).catch(() => {});
      left = Infinity;
      if (!cut) break;
      if (cuts % 2) await half.store.recover(null);
      if (half.has(`lore/${was}.html`)) await go(half.store);
      await half.store.recover(null);
      for (const rel of ends) assert.equal(half.get(rel), whole.get(rel), `${rel}, cut before step ${cuts + 1}`);
      assert.ok(!half.has('.neo/pages/.rename.json'), 'nothing is left to finish');
    }
    assert.ok(cuts >= 6, 'every step was cut');
  });
}

// Every-Comment-Keeps-Its-Words: a comment finds its place by its quote, which no rename rewrites.
test('a name the librarian has guessed at is reworded, until the writer answers it', async (t) => {
  const { store, put, get } = pagesLibrary(t);
  fill(put);
  const page: WikiPage = { id: 'lore/Harbour.html', title: 'Harbour', aliases: [], pantsing: false };
  const guess = { id: 'g', who: 'librarian', body: findingWords({ page, text: 'Harbour', pIdx: 0, off: 0, len: 7 }) };
  const guessed = (...replies: object[]) => JSON.stringify({ version: 1, marks: [{
    id: 'g', kind: 'comment', state: 'open', created: { who: 'librarian' }, anchor: { exact: 'Harbour' }, thread: [guess, ...replies],
  }] });
  for (const at of ['Bay', 'Cove']) put(`lore/${at}.html`, note(at, '<p>By <a href="Harbour.html">Harbour</a>.</p>'));
  put('.neo/marks/lore/Bay.html.json', guessed());
  put('.neo/marks/lore/Cove.html.json', guessed({ id: 'r', who: 'author', body: 'Yes, that one.' }));
  await rename(store);
  assert.equal(get('lore/Bay.html'), note('Bay', '<p>By <a href="Quay.html">Quay</a>.</p>'), 'a guess');
  assert.equal(get('lore/Cove.html'), note('Cove', '<p>By <a href="Quay.html">Harbour</a>.</p>'), 'a guess answered');
});

test('a link among the words a comment quotes keeps its words, and the others in the note do not', async (t) => {
  const { store, put, get } = pagesLibrary(t);
  fill(put);
  const body = (to: string, name: string) => `<p>Past the <a href="${to}.html">Harbour</a> light.</p>\n<p><a href="${to}.html">${name}</a></p>`;
  const quoting = (exact: string, state = 'open') => JSON.stringify({ version: 1, marks: [{ id: 'm', state, anchor: { exact }, created: { who: 'author' }, thread: [] }] });
  put('lore/Cove.html', note('Cove', body('Harbour', 'Harbour').replace('light', 'light, by day')));
  put('lore/Bay.html', note('Bay', body('Harbour', 'Old Harbour')));
  put('.neo/marks/lore/Bay.html.json', quoting('the Harbour light'));
  put('.neo/marks/lore/Cove.html.json', quoting('the Harbour light', 'resolved'));
  put('.neo/marks/lore/Harbour.html.json', quoting('I am Harbour'));
  put('.neo/book-fox-1/chapters/c1.json', quoting('Harbour'));
  await rename(store);
  assert.equal(get('lore/Bay.html'), note('Bay', body('Quay', 'Old Harbour')), 'quoted');
  assert.equal(get('lore/Quay.html'), note('Quay', '<p>I am <a href="Quay.html">Harbour</a>.</p>'), 'quoted in the note renamed');
  assert.equal(get('lore/Cove.html'), note('Cove', body('Quay', 'Quay').replace('>Harbour<', '>Quay<').replace('light', 'light, by day')), 'quoted by none that is open');
  assert.match(get('book-fox-1/chapters/c1.html'), /\[\[Quay\|Harbour\]\] at/, 'quoted in a chapter');
  assert.equal(get('wiki/Kelp.html'), '<p>[[Quay|Quay]]</p>');
});

test('the open book\'s chapters are handed back with the same words as a closed book\'s', async (t) => {
  const closed = pagesLibrary(t);
  fill(closed.put);
  await rename(closed.store);
  const { store, put, get } = pagesLibrary(t);
  fill(put);
  const done = await store.rename('lore/Harbour.html', 'Quay.html', 'book-fox-1');
  const chapter = 'book-fox-1/chapters/c1.html';
  assert.equal(get(chapter), NAMING[chapter], 'the open chapter is not written');
  const texts = [...get(chapter).matchAll(/<p>(.*?)<\/p>/g)].map((m) => m[1]!.replace(/<[^>]*>/g, ''));
  assert.deepEqual(applyToText(texts, done.deferred[0]!.edits), ['Down to [[Quay|Quay]] at [[Quay|Harbour]].', '[[Quay|the port]] [[Quay#Docks|Quay]]']);
  assert.equal(closed.get(chapter), '<p>Down to [[Quay|Quay]] at [[Quay|<b>Harbour</b>]].</p><p>[[Quay|the port]] [[Quay#Docks|Quay]]</p>');
});

// The writer's rename is the writer's commit: a line the librarian wrote whose link is
// reworded is the writer's from then on, as it already was when only its address changed.
test('a reworded line is committed as the writer\'s', async (t) => {
  isolateGitConfig(t, { name: 'Ada', email: 'ada@example.com' });
  const lib = tempLibrary(t);
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const layer = new GitLayer({
    git: lib.git, library: lib.library, settings: resolveSettings({}, () => {}),
    attributesFile: path.join(tempDir(t), 'attributes'),
    textconv: { command: `"${process.execPath}" "${path.join(root, 'tools', 'git', 'neo-textconv.js')}"` },
    log: () => {},
  });
  t.after(async () => { layer.stop(); await layer.drained(); });
  await layer.open();
  for (const [rel, text] of Object.entries(NAMING)) {
    mkdirSync(path.dirname(path.join(lib.library, rel)), { recursive: true });
    writeFileSync(path.join(lib.library, rel), text);
  }
  await layer.keepHistory();
  await lib.git.run(lib.library, ['add', '--all']);
  await lib.git.run(lib.library, ['commit', '--quiet', '--allow-empty', '--amend', '--no-edit', '--author', 'Librarian <librarian@example.com>']);
  const whose = async () => {
    const { stdout } = await lib.git.run(lib.library, ['blame', '--line-porcelain', '--', 'lore/Bay.html']);
    const line = stdout.slice(0, stdout.indexOf('\t<p>Past '));
    return line.slice(line.lastIndexOf('\nauthor ') + 8).split('\n')[0];
  };
  assert.equal(await whose(), 'Librarian', 'the line starts as the librarian\'s');
  const lines: string[] = [];
  const store = new PageStore({ library: () => lib.library, layer, log: (_, message) => { lines.push(message); } });

  await rename(store);

  assert.deepEqual((await log(lib.git, lib.library, '%an')).slice(0, 1), ['Ada']);
  assert.match(readFileSync(path.join(lib.library, 'lore/Bay.html'), 'utf8'), />Quay<\/a>/);
  assert.equal(await whose(), 'Ada');
  assert.ok(lines.includes('pages.rename'), 'the rename is logged');
});
