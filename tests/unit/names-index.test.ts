// Rules for the note index:
// - Changes-Show-In-The-Next-Answer: whatever the store changes, the pages a rename rewrote
//   among them, the next answer holds it; a change made outside NEO shows after refresh();
// - Only-What-Moved-Is-Reread: a note is read again only when its file changed;
// - Links-Follow-The-Notes: a link leads where a note of that name or address is now, never
//   by an old name, without the note that holds it being read again;
// - One-Bad-Note-Costs-One-Note: a note that does not read is logged and left out;
// - The-Build-Lets-Others-In: no more than a batch of notes is read in one turn of the loop.
// Every name here is made up.
import assert from 'node:assert/strict';
import { rmSync, statSync, utimesSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { NoteIndex, type NoteSource } from '../../src/hoard/names/note-index.ts';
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
  };
  const index = new NoteIndex(source, library.log);
  const readSince = () => read.splice(0).sort();
  return { ...library, index, readSince };
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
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
  assert.deepEqual(await index.deadNames(), [
    { name: 'Kelp', count: 3, notes: ['wiki/Log.html', 'wiki/Net.html'], file: false },
    { name: 'Chart.PNG', count: 1, notes: ['wiki/Log.html'], file: true },
    { name: 'Moon Pull', count: 1, notes: ['wiki/Log.html'], file: false },
    { name: 'Survey.pdf', count: 1, notes: ['wiki/Log.html'], file: true },
  ]);
  put('wiki/Kelp.html', '<p>a</p>');
  await index.refresh();
  assert.deepEqual((await index.deadNames()).map((d) => d.name), ['Chart.PNG', 'Moon Pull', 'Survey.pdf']);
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
