// Rules for the note index:
// - Changes-Show-In-The-Next-Answer: whatever the store changes, the pages a rename rewrote
//   among them, the next answer holds it; a change made outside NEO shows after refresh();
// - Only-What-Moved-Is-Reread: a note is read again only when its file changed;
// - Links-Follow-The-Notes: a link leads where a note of that name or address is now, never
//   by an old name, without the note that holds it being read again;
// - Questions-Wait-For-No-Look: a question waits for the first build and for the store's own
//   changes, and never for a look at the disk; one that fails leaves the answers standing;
// - A-Failed-Walk-Loses-Nothing: what a failed walk was to find, the next one finds;
// - One-Order: whatever order the disk lists notes in, the answers come in one order;
// - Edits-Are-Cheap: a note that is edited costs no other note's links a second reading;
// - One-Bad-Note-Costs-One-Note: a note that does not read is logged and left out;
// - The-Build-Lets-Others-In: no more than a batch of notes is read in one turn of the loop.
// Every name here is made up.
import assert from 'node:assert/strict';
import { rmSync, statSync, utimesSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { NoteIndex, type NoteSource } from '../../src/hoard/names/note-index.ts';
import type { DeadName } from '../../src/hoard/names/types.ts';
import { pagesLibrary } from './pages-support.ts';

type T = Parameters<typeof pagesLibrary>[0];

const note = (body: string, head = '') => `<!doctype html>\n<meta charset="utf-8">\n${head}<body>\n${body}\n</body>\n`;
const alias = (name: string) => `<meta name="aliases" content="${name}">\n`;
const topicOf = (href: string) => `<link rel="topic" href="${href}">\n`;

/** A library with an index over it that counts what it reads. */
function indexed(t: T) {
  const library = pagesLibrary(t);
  const read: string[] = [];
  const source: NoteSource = {
    entries: () => library.store.entries(),
    read: (id) => { read.push(id); return library.store.read(id); },
    onChange: (fn) => library.store.onChange(fn),
    onStopped: (fn) => library.store.onStopped(fn),
  };
  const index = new NoteIndex(source, library.log);
  const readSince = () => read.splice(0).sort();
  return { ...library, index, readSince };
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
const dead = async (index: NoteIndex) => (await index.deadNames()).names;
/** A dead name without what tells it to the writer: the sentence, where a note for it goes and what it is near. */
const bare = ({ name, count, notes, file }: DeadName) => ({ name, count, notes, file });
const leads = async (index: NoteIndex, id: string) => (await index.facts(id))!.links.map((l) => [l.name, l.to]);

test('the names list every note with its folder, old names, words and time, and builds once', async (t) => {
  const { index, put, library, readSince, logged } = indexed(t);
  put('wiki/Ports/Tide Tables.html', note('<p>Twice a day.</p>', alias('Low water times')));
  put('sources/Log.html', '<p>Fog at dawn, again.</p>');
  const { rows, revision } = await index.names();
  assert.deepEqual(rows, [
    { id: 'sources/Log.html', title: 'Log', folder: 'sources', aliases: [], words: 4, mtime: statSync(path.join(library, 'sources/Log.html')).mtimeMs },
    { id: 'wiki/Ports/Tide Tables.html', title: 'Tide Tables', folder: 'wiki/Ports', aliases: ['Low water times'], words: 3, mtime: statSync(path.join(library, 'wiki/Ports/Tide Tables.html')).mtimeMs },
  ]);
  assert.deepEqual(readSince(), ['sources/Log.html', 'wiki/Ports/Tide Tables.html']);
  assert.equal((await index.names()).revision, revision);
  assert.deepEqual(readSince(), []);
  assert.deepEqual([logged('pages.names.build').length, logged('pages.names.refresh').length], [1, 0], 'a second ask walks nothing');
});

test('a write, a create and a rename through the store show in the next answer, rewritten pages too', async (t) => {
  const { index, store, put, readSince, logged } = indexed(t);
  put('wiki/Tide.html', '<p>one</p>');
  put('wiki/Quay.html', '<p>Wait for [[Tide]].</p>');
  put('wiki/Gull.html', '<p>unmoved</p>');
  let was = (await index.names()).revision;
  // asked before any change, so what was worked out then must not be answered after one
  assert.deepEqual(await leads(index, 'wiki/Quay.html'), [['Tide', 'wiki/Tide.html']]);
  readSince();
  const answers = async () => {
    const now = await index.names();
    assert.notEqual(now.revision, was);
    was = now.revision;
    return now.rows;
  };

  assert.deepEqual(await store.write('wiki/Tide.html', '<p>one</p>', '<p>one more</p>'), { ok: true });
  assert.equal((await answers()).find((r) => r.id === 'wiki/Tide.html')!.words, 2);
  assert.deepEqual(readSince(), ['wiki/Tide.html']);

  await store.create('wiki', 'Moon.html', '<p>[[Gull]]</p>');
  assert.deepEqual(ids(await answers()), ['wiki/Gull.html', 'wiki/Moon.html', 'wiki/Quay.html', 'wiki/Tide.html']);
  assert.deepEqual(readSince(), ['wiki/Moon.html']);

  await store.rename('wiki/Tide.html', 'Surf.html', null);
  assert.deepEqual(ids(await answers()), ['wiki/Gull.html', 'wiki/Moon.html', 'wiki/Quay.html', 'wiki/Surf.html']);
  assert.deepEqual(await leads(index, 'wiki/Quay.html'), [['Surf', 'wiki/Surf.html']]);
  assert.deepEqual(readSince(), ['wiki/Quay.html', 'wiki/Surf.html'], 'the page the rename rewrote is read again, though the store told of no change to it');
  assert.equal(logged('pages.names.refresh').length, 3);
});

test('a write through the store is read even when the file keeps its size and time', async (t) => {
  const { index, store, put, library } = indexed(t);
  put('wiki/Bell.html', '<p>[[Tide]]</p>');
  const file = path.join(library, 'wiki/Bell.html');
  const past = new Date('2025-03-04T05:06:07Z');
  utimesSync(file, past, past);
  assert.deepEqual(await leads(index, 'wiki/Bell.html'), [['Tide', null]]);
  await store.write('wiki/Bell.html', '<p>[[Tide]]</p>', '<p>[[Gull]]</p>');
  utimesSync(file, past, past);
  assert.deepEqual(await leads(index, 'wiki/Bell.html'), [['Gull', null]]);
});

test('changes made outside NEO show after refresh, not before, and reread only what moved', async (t) => {
  const { index, put, library, readSince } = indexed(t);
  put('wiki/Tide.html', '<p>one</p>');
  put('wiki/Quay.html', '<p>stone</p>');
  put('wiki/Gull.html', '<p>grey</p>');
  const first = await index.names();
  readSince();
  put('wiki/Tide.html', '<p>one two three</p>');
  put('lore/Bell.html', note('<p>bronze</p>'));
  rmSync(path.join(library, 'wiki/Gull.html'));
  assert.deepEqual(await index.names(), first);

  await index.refresh();
  const now = await index.names();
  assert.deepEqual(now.rows.map((r) => [r.id, r.words]), [['lore/Bell.html', 1], ['wiki/Quay.html', 1], ['wiki/Tide.html', 3]]);
  assert.notEqual(now.revision, first.revision);
  assert.deepEqual(readSince(), ['lore/Bell.html', 'wiki/Tide.html']);
  await index.refresh();
  assert.equal((await index.names()).revision, now.revision, 'a refresh that finds nothing changes no revision');
});

test('links lead to a note once it exists and nowhere once it goes, without reading the linking note again', async (t) => {
  const { index, put, library, readSince } = indexed(t);
  put('wiki/Log.html', note('<p>[[Bell]] by <a href="../lore/Moon.html">moon</a>.</p>'));
  assert.deepEqual(await leads(index, 'wiki/Log.html'), [['Bell', null], ['../lore/Moon.html', null]]);
  readSince();

  put('sources/bell.html', '<p>a source</p>');
  put('lore/Moon.html', note('<p>pale</p>'));
  await index.refresh();
  assert.deepEqual(await leads(index, 'wiki/Log.html'), [['Bell', 'sources/bell.html'], ['../lore/Moon.html', 'lore/Moon.html']]);
  // a wiki page takes the name from a source
  put('wiki/Bell.html', '<p>a page</p>');
  await index.refresh();
  assert.equal((await leads(index, 'wiki/Log.html'))[0]![1], 'wiki/Bell.html');

  for (const rel of ['wiki/Bell.html', 'sources/bell.html', 'lore/Moon.html']) rmSync(path.join(library, rel));
  await index.refresh();
  assert.deepEqual(await leads(index, 'wiki/Log.html'), [['Bell', null], ['../lore/Moon.html', null]]);
  assert.ok(!readSince().includes('wiki/Log.html'));
});

test('an old name never answers a link, and an address answers only the file it names', async (t) => {
  const { index, put } = indexed(t);
  put('wiki/Tide Tables.html', note('<p>x y</p>', alias('Low water times')));
  put('wiki/Log.html', note('<p>[[Low water times]], [[tide tables]], <a href="Ports/Tide%20Tables.html">there</a>.</p>'));
  assert.deepEqual(await leads(index, 'wiki/Log.html'), [
    ['Low water times', null], ['tide tables', 'wiki/Tide Tables.html'], ['Ports/Tide%20Tables.html', null],
  ]);
});

test('backlinks give each linking note with its sentences, topics marked and without one, and not the note itself', async (t) => {
  const { index, put } = indexed(t);
  put('wiki/Bell.html', note('<p>I am [[Bell]].</p>'));
  put('wiki/Watch.html', note('<p>Ring the [[Bell]] at noon. Then <a href="Bell.html">it</a> rests.</p>'));
  put('lore/Yard.html', note('<p>Bronze.</p>', topicOf('../wiki/Bell.html')));
  put('lore/Alloy.html', note('<p>Melt [[Bell]] down.</p>', '<meta name="topics" content="[[Bell]]">\n'));
  put('wiki/Gull.html', note('<p>[[Watch]]</p>'));
  assert.deepEqual(await index.backlinks('wiki/Bell.html'), [
    { id: 'lore/Alloy.html', title: 'Alloy', folder: 'lore', topic: true, sentences: [{ text: 'Melt Bell down.', at: [5, 9] }] },
    { id: 'wiki/Watch.html', title: 'Watch', folder: 'wiki', topic: false, sentences: [{ text: 'Ring the Bell at noon.', at: [9, 13] }, { text: 'Then it rests.', at: [5, 7] }] },
    { id: 'lore/Yard.html', title: 'Yard', folder: 'lore', topic: true, sentences: [] },
  ]);
  assert.deepEqual(await index.backlinks('wiki/Gull.html'), []);
  assert.deepEqual(await index.backlinks('wiki/Nobody.html'), []);
  assert.equal(await index.facts('wiki/Nobody.html'), null);
});

test('dead names count each use of a name that leads nowhere, and mark those that read as files', async (t) => {
  const { index, put } = indexed(t);
  put('wiki/Log.html', note('<p>[[Kelp]] and [[kelp|weed]]. ![[Chart.PNG]] [[Survey.pdf]] [[Rope]]</p>', topicOf('../lore/Moon%20Pull.html')));
  put('wiki/Net.html', note('<p><a href="Kelp.html">it</a> and <a href="../INDEX.html">the index</a> and [[Rope]].</p>'));
  put('wiki/Rope.html', note('<p>coiled</p>'));
  assert.deepEqual((await dead(index)).map(bare), [
    { name: 'Kelp', count: 3, notes: ['wiki/Log.html', 'wiki/Net.html'], file: false },
    { name: 'Chart.PNG', count: 1, notes: ['wiki/Log.html'], file: true },
    { name: 'Moon Pull', count: 1, notes: ['wiki/Log.html'], file: false },
    { name: 'Survey.pdf', count: 1, notes: ['wiki/Log.html'], file: true },
  ]);
  put('wiki/Kelp.html', '<p>a</p>');
  await index.refresh();
  assert.deepEqual((await dead(index)).map((d) => d.name), ['Chart.PNG', 'Moon Pull', 'Survey.pdf']);
});

test('a name one note goes by as another name is not dead, and one that two notes share still is', async (t) => {
  const { index, put } = indexed(t);
  const alias = (name: string) => `<meta name="aliases" content="${name}">\n`;
  put('wiki/Log.html', note('<p>[[Who holds the lamp?]] and [[who holds the lamp?|she]] and [[The Fair]] and [[Kelp]].</p>'));
  assert.deepEqual((await dead(index)).map((d) => [d.name, d.count]), [['Who holds the lamp?', 2], ['Kelp', 1], ['The Fair', 1]]);
  put('wiki/Who holds the lamp.html', note('<p>x</p>', alias('Who holds the lamp?')));
  put('wiki/Drowned.html', note('<p>x</p>', alias('The Fair')));
  put('wiki/Spring.html', note('<p>x</p>', alias('The Fair')));
  await index.refresh();
  assert.deepEqual((await dead(index)).map((d) => [d.name, d.count]), [['Kelp', 1], ['The Fair', 1]]);
});

// Used-By-Most-Comes-First: by how many notes use it, then by how many links, then by the alphabet
test('the names come by how many notes use them, however often one note does', async (t) => {
  const { index, put } = indexed(t);
  put('lore/A.html', note('<p>[[Kelp]] [[Kelp]] [[Kelp]] [[Reed]] [[Moss]] [[Moss]] [[Fern]]</p>'));
  put('lore/B.html', note('<p>[[Reed]]</p>'));
  assert.deepEqual((await dead(index)).map((d) => [d.name, d.notes.length, d.count]), [['Reed', 2, 2], ['Kelp', 1, 3], ['Moss', 1, 2], ['Fern', 1, 1]]);
});

// Shown-Where-It-Is-Used: a sentence as a reader sees it, and the note that has it
test('a dead name comes with the first sentence that uses it, and a topic with none', async (t) => {
  const { index, put } = indexed(t);
  put('lore/Act One.html', note('<p>x</p>', topicOf('../lore/Moon%20Pull.html')));
  put('lore/Act Two.html', note('<p>Rain. She paid the [[Ferry Toll|fare]] with <a href="Moon%20Pull.html">the moon</a> &amp; left. Fog.</p>', '<meta name="topics" content="[[Kelp]]">\n<meta name="topics" content="[[Reed]]">\n'));
  put('lore/Act Zed.html', note('<p>Another [[Ferry Toll]] and [[Kelp]].</p>'));
  const long = `${'Up and down the wall they went, '.repeat(20)}`;
  put('writing/Long.html', note(`<p>${long}past the [[Reed Bed]], ${long}and home.</p><p>${'\u{1F41F}'.repeat(300)}[[Gull]]</p>`));
  const by = Object.fromEntries((await dead(index)).map((d) => [d.name, d.used]));
  assert.deepEqual(by['Ferry Toll'], { id: 'lore/Act Two.html', title: 'Act Two', words: { text: 'She paid the fare with the moon & left.', at: [13, 17] } });
  assert.deepEqual(by['Moon Pull'], { id: 'lore/Act Two.html', title: 'Act Two', words: { text: 'She paid the fare with the moon & left.', at: [23, 31] } });
  assert.deepEqual(by['Kelp'], { id: 'lore/Act Zed.html', title: 'Act Zed', words: { text: 'Another Ferry Toll and Kelp.', at: [23, 27] } }, 'words before a topic, wherever they are');
  assert.deepEqual(by['Reed'], { id: 'lore/Act Two.html', title: 'Act Two', words: null });
  for (const name of ['Reed Bed', 'Gull']) {
    const { text, at } = by[name]!.words!;
    assert.equal(text.slice(...at), name);
    assert.ok(text.length < 320 && text.startsWith('\u2026') && text.isWellFormed(), text);
  }
  assert.match(by['Reed Bed']!.words!.text, /^\u2026(?:Up|and|down|the|wall|they|went,) .*went, past the Reed Bed, Up and .* (?:Up|and|down|the|wall|they|went,)\u2026$/);
});

// Starts-Where-It-Will-Be-Found: in the folder an address waits at, where a note can be made there
test('a dead name says what to start: the note an address waits for, or the name alone', async (t) => {
  const { index, put } = indexed(t);
  put('lore/Log.html', note('<p>[[moon pull]] <a href="Harbours/Moon%20Pull.html">it</a> <a href="../wiki/Reed.html">no</a> <a href="../lore/Fern.md">no</a> [[Kelp]] <a href="A%20%5Bb%5D.html">no</a></p>'));
  assert.deepEqual(Object.fromEntries((await dead(index)).map((d) => [d.name, d.start])), {
    'moon pull': { title: 'Moon Pull', folder: 'lore/Harbours' }, Reed: { title: 'Reed' }, Fern: { title: 'Fern' }, Kelp: { title: 'Kelp' }, 'A [b]': { title: 'A [b]' },
  });
});

// Points-Only-Where-It-Would-Lead: a slip is of a note that a link by its title reaches
test('a dead name comes with the notes it is probably a slip of, and a file with none', async (t) => {
  const { index, put } = indexed(t);
  put('lore/Log.html', note('<p>[[Ferry Toll]] [[Kelp]] [[Harbour Mapp.png]] [[The Fair Folk]] [[Old Mills]] [[Lamp [x]]]</p>'));
  assert.deepEqual((await dead(index)).flatMap((d) => d.near), []);
  put('sources/Ferry Tolls.html', '<p>x</p>');
  put('lore/Ferry Tolls.html', note('<p>x</p>'));
  put('lore/Harbour Map.png.html', note('<p>x</p>'));
  put('lore/Drowned.html', note('<p>x</p>', alias('The Fair Folk')));
  put('lore/Spring.html', note('<p>x</p>', alias('The Fair Folk')));
  put('lore/Old Mill#.html', note('<p>x</p>'));
  await index.refresh();
  assert.deepEqual(Object.fromEntries((await dead(index)).map((d) => [d.name, d.near.map((n) => n.id)])), {
    'Ferry Toll': ['lore/Ferry Tolls.html'], Kelp: [], 'Harbour Mapp.png': [], 'The Fair Folk': ['lore/Drowned.html', 'lore/Spring.html'], 'Old Mills': [], 'Lamp [x': [],
  });
});

test('a name written with the folder before it is a slip as the name alone is', async (t) => {
  const { index, put } = indexed(t);
  put('lore/Harbour Master.html', note('<p>x</p>'));
  put('lore/Log.html', note('<p>[[lore/Harbor Mastr]] [[lore/Coast/Kelp]]</p>'));
  assert.deepEqual((await dead(index)).map((d) => [d.name, d.near.map((n) => n.id)]), [['lore/Harbor Mastr', ['lore/Harbour Master.html']], ['lore/Coast/Kelp', []]]);
});

test('the dead names come without a list to a caller who has them, and are worked out once', async (t) => {
  const { index, store, put } = indexed(t);
  put('lore/Log.html', note('<p>[[Ferry Toll]]</p>'));
  const { revision, names } = await index.deadNames();
  assert.deepEqual(await index.deadNames(revision), { revision });
  assert.equal((await index.deadNames(revision - 1)).names, names);
  const now = note('<p>[[Ferry Toll]] [[Kelp]]</p>');
  assert.deepEqual(await store.write('lore/Log.html', note('<p>[[Ferry Toll]]</p>'), now), { ok: true });
  assert.deepEqual((await index.deadNames(revision)).names!.map((d) => d.name), ['Ferry Toll', 'Kelp']);
});

test('a note that does not read is logged and left out, and is read again at the next walk', async (t) => {
  const { store, put, log, logged } = pagesLibrary(t);
  put('wiki/Tide.html', '<p>one</p>');
  put('wiki/Wreck.html', '<p>two</p>');
  let broken = true;
  const index = new NoteIndex({
    entries: () => store.entries(),
    read: async (id) => {
      if (broken && id === 'wiki/Wreck.html') throw new Error('the disk said no');
      return store.read(id);
    },
    onChange: (fn) => store.onChange(fn),
    onStopped: (fn) => store.onStopped(fn),
  }, log);
  assert.deepEqual(ids((await index.names()).rows), ['wiki/Tide.html']);
  assert.deepEqual(logged('pages.names: a note does not read, so it is left out').map((l) => [l.level, l.data]),
    [['warn', { id: 'wiki/Wreck.html', why: 'Error: the disk said no' }]]);
  broken = false;
  await index.refresh();
  assert.deepEqual(ids((await index.names()).rows), ['wiki/Tide.html', 'wiki/Wreck.html']);
});

test('a large library is read a batch at a time, with a turn of the loop between', async () => {
  const perTurn = async (count: number) => {
    let turn = 0;
    const reads = new Map<number, number>();
    let done = false;
    const tick = () => { turn++; if (!done) setImmediate(tick); };
    // every read answers at once, so only the index itself can let a turn pass
    const index = new NoteIndex({
      async *entries() {
        for (let i = 0; i < count; i++) yield { id: `wiki/N${i}.html`, tree: 'wiki', path: `N${i}.html`, title: `N${i}`, size: 1, mtime: 1 };
      },
      read: async (id) => {
        reads.set(turn, (reads.get(turn) ?? 0) + 1);
        return { id, tree: 'wiki', path: id.slice(5), title: id.slice(5, -5), html: '<p>a</p>' };
      },
      onChange: () => () => {},
      onStopped: () => () => {},
    }, () => {});
    setImmediate(tick);
    assert.equal((await index.names()).rows.length, count);
    done = true;
    return [...reads.values()];
  };
  assert.deepEqual(await perTurn(5), [5]);
  const large = await perTurn(100);
  assert.ok(large.length >= 4 && Math.max(...large) <= 32, `reads in each turn: ${large}`);
});

/** A library of made-up pages in memory, whose walk and reads a test can hold back or break. */
function inMemory(pages: Record<string, string>, held: { page?: () => Promise<void> | void; read?: (id: string) => Promise<void> | void } = {}) {
  const files = new Map(Object.entries(pages));
  let tell: (page: string) => void = () => {};
  let time = 0;
  const seen: string[] = [];
  const source: NoteSource = {
    async *entries() {
      for (const [id, html] of [...files]) {
        await held.page?.();
        seen.push(id);
        yield { id, tree: 'wiki', path: id.slice(5), title: id.slice(5, -5), size: html.length, mtime: time };
      }
    },
    read: async (id) => {
      const html = files.get(id)!;
      await held.read?.(id);
      return { id, tree: 'wiki', path: id.slice(5), title: id.slice(5, -5), html };
    },
    onChange: (fn) => {
      tell = (page) => fn({ page, kind: 'edit', who: 'author', before: '', after: '' });
      return () => {};
    },
    onStopped: () => () => {},
  };
  return {
    index: new NoteIndex(source, () => {}), files, held, seen,
    /** A change through the store. */
    save: (id: string, html: string) => { files.set(id, html); tell(id); },
    /** A change made outside. */
    outside: (id: string, html: string) => { files.set(id, html); time++; },
  };
}

const wordsOf = async (index: NoteIndex) => (await index.names()).rows.map((r) => [r.id, r.words]);
/** A gate that holds what waits on it until it is opened. */
function gate() {
  let open!: () => void;
  const shut = new Promise<void>((resolve) => { open = resolve; });
  return { shut, open };
}

test('a question is answered while a look at the disk runs, and the store\'s own change waits for no such look', async () => {
  const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`wiki/N${i}.html`, '<p>[[N1]]</p>']));
  const lib = inMemory(many);
  assert.equal((await lib.index.names()).rows.length, 50);
  const slow = gate();
  lib.held.page = () => (lib.seen.length >= 60 ? slow.shut : undefined);
  lib.outside('wiki/N3.html', '<p>one two three</p>');
  const look = lib.index.refresh();
  // the look never gets past its tenth note, and all four questions are answered
  assert.equal((await lib.index.names()).rows[0]!.words, 1);
  assert.equal((await lib.index.backlinks('wiki/N1.html')).length, 49);
  assert.deepEqual(await dead(lib.index), []);
  assert.equal((await lib.index.facts('wiki/N3.html'))!.words, 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(lib.seen.length, 60);

  lib.save('wiki/N4.html', '<p>one two</p>');
  const asked = lib.index.facts('wiki/N4.html');
  lib.held.page = undefined;
  slow.open();
  await look;
  // the look gave way at its next note, and settles once one whole walk has done for both
  assert.equal(lib.seen.length, 61 + 50);
  assert.equal((await asked)!.words, 2);
  assert.equal((await lib.index.facts('wiki/N3.html'))!.words, 3);
  assert.equal(lib.seen.length, 61 + 50);
});

test('a look at the disk that fails is told to its caller, and the old answers stand', async () => {
  const lib = inMemory({ 'wiki/Tide.html': '<p>one</p>' });
  await lib.index.names();
  lib.outside('wiki/Tide.html', '<p>one two</p>');
  lib.held.page = () => { throw new Error('the disk said no'); };
  const look = lib.index.refresh();
  const beside = wordsOf(lib.index);
  await assert.rejects(look, /the disk said no/);
  assert.deepEqual(await beside, [['wiki/Tide.html', 1]]);
  assert.deepEqual(await wordsOf(lib.index), [['wiki/Tide.html', 1]]);
  lib.held.page = undefined;
  await lib.index.refresh();
  assert.deepEqual(await wordsOf(lib.index), [['wiki/Tide.html', 2]]);
});

test('a first build or a needed walk that fails is thrown to every question that waits, and tried again at the next', async () => {
  const lib = inMemory({ 'wiki/Tide.html': '<p>one</p>', 'wiki/Bell.html': '<p>a</p>' });
  const broken = () => { throw new Error('the disk said no'); };
  lib.held.page = broken;
  const asked = await Promise.allSettled([lib.index.names(), lib.index.deadNames(), lib.index.backlinks('wiki/Tide.html')]);
  assert.deepEqual(asked.map((a) => a.status), ['rejected', 'rejected', 'rejected']);
  lib.held.page = undefined;
  assert.deepEqual(await wordsOf(lib.index), [['wiki/Bell.html', 1], ['wiki/Tide.html', 1]]);

  // the file keeps its size and time, so only what the store told can bring it in
  lib.save('wiki/Tide.html', '<p>a b</p>');
  lib.held.page = broken;
  await assert.rejects(lib.index.names(), /the disk said no/);
  await assert.rejects(lib.index.names(), /the disk said no/);
  lib.held.page = undefined;
  assert.deepEqual(await wordsOf(lib.index), [['wiki/Bell.html', 1], ['wiki/Tide.html', 2]]);
});

test('a change made while a walk reads is in the answer to the next question', async () => {
  const slow = gate();
  const lib = inMemory({ 'wiki/Tide.html': '<p>one</p>' }, { read: () => slow.shut });
  const first = wordsOf(lib.index);
  await new Promise((resolve) => setImmediate(resolve));
  // the walk holds the old words of the note by now, and size and time do not show the change
  lib.save('wiki/Tide.html', '<p>a b</p>');
  const second = wordsOf(lib.index);
  slow.open();
  assert.deepEqual(await first, [['wiki/Tide.html', 1]]);
  assert.deepEqual(await second, [['wiki/Tide.html', 2]]);

  // and so when the question comes only once the walk has ended
  const again = gate();
  lib.held.read = () => again.shut;
  lib.outside('wiki/Tide.html', '<p>c d</p>');
  const look = lib.index.refresh();
  await new Promise((resolve) => setImmediate(resolve));
  lib.save('wiki/Tide.html', '<p>c, e f</p>');
  again.open();
  await look;
  assert.deepEqual(await wordsOf(lib.index), [['wiki/Tide.html', 3]]);
});

test('a rename that stops part way shows in the next answer as far as it got', async (t) => {
  const { library, store, put, log } = pagesLibrary(t, { onStep: (step) => { if (step === 'rewrite') throw new Error('power cut'); } });
  put('wiki/Tide.html', '<p>x</p>');
  put('wiki/Quay.html', '<p>[[Tide]]</p>');
  const index = new NoteIndex(store, log);
  assert.equal((await index.backlinks('wiki/Tide.html')).length, 1);
  await assert.rejects(store.rename('wiki/Tide.html', 'Surf.html', null), /power cut/);
  assert.deepEqual(ids((await index.names()).rows), ['wiki/Quay.html', 'wiki/Surf.html'], library);
  assert.deepEqual((await dead(index)).map((d) => d.name), ['Tide']);
});

test('a name a note answers to is not dead, whatever address misses it, and an extension is no part of a name', async (t) => {
  const { index, put, library } = indexed(t);
  put('wiki/Tide.html', '<p>x</p>');
  put('wiki/Log.html', note('<p><a href="Tide.md">a</a> <a href="../lore/Tide.html">b</a> <a href="Tide.HTML">c</a> <a href="Moon.HTML">d</a> [[moon]] <a href="../lore/Moon.Md">e</a> [[ ]] [[ |x]] [[/]]</p>'));
  put('wiki/Reel.html', note('<p>[[Memo.m4a]] ![[Clip.MP4]] [[Notes on mp4]]</p>'));
  assert.deepEqual((await dead(index)).map((d) => [d.name, d.count, d.file]),
    [['Moon', 3, false], ['Clip.MP4', 1, true], ['Memo.m4a', 1, true], ['Notes on mp4', 1, false]]);
  // an address is still resolved exactly
  assert.deepEqual((await leads(index, 'wiki/Log.html')).slice(0, 3), [['Tide.md', null], ['../lore/Tide.html', null], ['Tide.HTML', null]]);
  // once the note goes, its name is dead by all three
  rmSync(path.join(library, 'wiki/Tide.html'));
  await index.refresh();
  assert.deepEqual(bare((await dead(index))[1]!), { name: 'Tide', count: 3, notes: ['wiki/Log.html'], file: false });
});

test('notes of one title come in one order, whatever order the disk lists them in', async () => {
  const pages = Object.entries({
    'wiki/Ports/Log.html': '<p>[[Bell]]</p>', 'wiki/Log.html': '<p>[[Bell]]</p>', 'wiki/Ashore/Log.html': '<p>[[Bell]]</p>',
    'wiki/Ports/Bell.html': '<p>x</p>', 'wiki/Ashore/Bell.html': '<p>x</p>', 'wiki/Reef.html': '<p>[[Log]] [[Kelp]]</p>',
  });
  const answersOf = async (list: typeof pages) => {
    const { index } = inMemory(Object.fromEntries(list));
    return [ids((await index.names()).rows), ids(await index.backlinks('wiki/Ashore/Bell.html')), (await index.backlinks('wiki/Ports/Bell.html')).length,
      await leads(index, 'wiki/Reef.html')];
  };
  const wanted = [
    ['wiki/Ashore/Bell.html', 'wiki/Ashore/Log.html', 'wiki/Log.html', 'wiki/Ports/Bell.html', 'wiki/Ports/Log.html', 'wiki/Reef.html'],
    ['wiki/Ashore/Log.html', 'wiki/Log.html', 'wiki/Ports/Log.html'], 0, [['Log', 'wiki/Ashore/Log.html'], ['Kelp', null]],
  ];
  assert.deepEqual(await answersOf(pages), wanted);
  assert.deepEqual(await answersOf(pages.toReversed()), wanted);
});

test('the names come without rows to a caller who has them', async () => {
  const lib = inMemory({ 'wiki/Tide.html': '<p>one</p>' });
  const { revision } = await lib.index.names();
  assert.deepEqual(await lib.index.names(revision), { revision });
  assert.equal((await lib.index.names(revision - 1)).rows!.length, 1);
  lib.save('wiki/Tide.html', '<p>one two</p>');
  const next = await lib.index.names(revision);
  assert.notEqual(next.revision, revision);
  assert.equal(next.rows![0]!.words, 2);
});

test('after an edit no link name of another note is looked up again', async (t) => {
  const lib = inMemory(Object.fromEntries(Array.from({ length: 50 }, (_, i) =>
    [`wiki/N${i}.html`, `<p>${Array.from({ length: 20 }, (_, k) => `[[Reef ${i} ${k}]]`).join(' ')} [[N1]]</p>`])));
  await lib.index.names();
  // a name is folded each time it is looked up
  const folds = t.mock.method(String.prototype, 'normalize').mock;
  const lookups = async () => {
    const before = folds.callCount();
    const links = (await lib.index.backlinks('wiki/N1.html')).length;
    return [folds.callCount() - before, links];
  };
  const [first, links] = await lookups();
  assert.ok(first! >= 1000 && links === 49, `${first} lookups, ${links} notes`);
  lib.save('wiki/N2.html', '<p>[[Shoal]] [[Reef 3 4]]</p>');
  assert.deepEqual(await lookups(), [1, 48]);
  assert.deepEqual(await lookups(), [0, 48]);
  // a note that comes can answer any name
  lib.save('wiki/Shoal.html', '<p>[[N1]]</p>');
  const [anew, more] = await lookups();
  assert.ok(anew! >= 950 && more === 49, `${anew} lookups, ${more} notes`);
});

test('used values count the notes that hold each, most used first then by text, and read nothing again', async (t) => {
  const { index, store, put, readSince } = indexed(t);
  const meta = (name: string, content: string) => `<meta name="${name}" content="${content}">\n`;
  put('wiki/Ebb.html', note('<p>x</p>', meta('type', 'lore') + meta('tags', 'salt') + meta('tags', 'rope') + meta('tags', 'salt')
    + meta('pipeline.state', 'sent') + meta('created', '2026-01-01') + meta('modified', '2026-01-02') + meta('aliases', 'Low water')
    + meta('title', 'Ebb tide') + meta('provenance.origin', 'a drawer') + meta('constructor', 'c')));
  put('wiki/Flow.html', note('<p>x</p>', meta('type', 'writing') + meta('tags', 'rope') + meta('tags', 'brine') + meta('provenance', 'by hand')
    + meta('stage', '') + topicOf('Gull%20Rock.html')));
  put('sources/Log.html', note('<p>x</p>', meta('type', 'writing') + meta('tags', 'rope') + meta('topics', '[[Gull Rock]]')));
  await index.names();
  readSince();
  const used = (value: string, count: number) => ({ value, count });
  assert.deepEqual(await index.values(), {
    type: [used('writing', 2), used('lore', 1)],
    tags: [used('rope', 3), used('brine', 1), used('salt', 1)],
    'pipeline.state': [used('sent', 1)],
    constructor: [used('c', 1)],
    topics: [used('Gull Rock', 2)],
  });
  assert.deepEqual(readSince(), []);

  await store.create('wiki', 'Moon.html', note('<p>x</p>', meta('type', 'lore') + meta('stage', 'baby')));
  const now = await index.values();
  assert.deepEqual([now['type'], now['stage']], [[used('lore', 2), used('writing', 2)], [used('baby', 1)]]);
  assert.deepEqual(readSince(), ['wiki/Moon.html']);
});
