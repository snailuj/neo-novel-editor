// Rules for "changed lately", which the front page and Ctrl+O both show:
// - Recent-From-History: a note stands where the history puts it, not its file's date, and an
//   edit made through the app counts from the moment it is made;
// - Librarian-Gets-Three: a note whose newest change is the librarian's takes one of three
//   places; any other stands where the writer last changed it; of those changed at one moment the
//   same three have them, for no two disks list a folder in the same order;
// - Renamed-Notes-Keep-Their-Place, and one that is gone or not served is not listed;
// - From-Memory: only the first question waits for a look, which waits for the history to be ready; a
//   change made while one runs is not forgotten; one that fails is told and tried again;
// - with no history, or none that can be read, it goes by the files' dates and names nobody, and what
//   git said is for the log alone; so does a note only the cut end of a shallow copy knows.
// Every name here is made up.
import assert from 'node:assert/strict';
import { rmSync, utimesSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { NoteTimes, Times } from '../../server/history/note-times.ts';
import { Lately } from '../../src/hoard/pages/lately.ts';
import { pagesLibrary } from './pages-support.ts';

const NOW = Date.now();
const ago = (minutes: number) => NOW - minutes * 60_000;

/** A library whose files all bear a date of now, as after a sync, and a history told by the test. */
function lately(t: { after(fn: () => void): void }, told: Record<string, Times> | null, { open = [] as string[], serves = undefined as ((p: string) => boolean) | undefined } = {}) {
  const books = pagesLibrary(t, { serves });
  const history = { looks: 0, times: told && new Map(Object.entries(told)), open: new Set(open), fail: null as Error | null, wait: Promise.resolve() };
  for (const id of history.times?.keys() ?? []) books.put(id, '<p>x</p>');
  const read = async (): Promise<NoteTimes | null> => {
    history.looks++;
    await history.wait;
    if (history.fail) throw history.fail;
    return history.times && { times: new Map(history.times), open: history.open };
  };
  const list = new Lately(books.store, read, Promise.resolve(), books.log);
  const date = (id: string, when: number) => utimesSync(path.join(books.library, id), new Date(when), new Date(when));
  const ids = async () => (await list.list()).map((n) => n.id);
  return { ...books, history, list, date, ids };
}

test('a note stands where the history puts it, with who changed it', async (t) => {
  const { list } = lately(t, { 'lore/Tide.html': { writer: ago(60) }, 'lore/Coast.html': { writer: ago(90), librarian: ago(30) }, 'inbox/Kelp.html': { writer: ago(10), librarian: ago(20) } });
  assert.deepEqual(await list.list(), [
    { id: 'inbox/Kelp.html', at: ago(10), by: 'writer' },
    { id: 'lore/Coast.html', at: ago(30), by: 'librarian' },
    { id: 'lore/Tide.html', at: ago(60), by: 'writer' },
  ]);
});

test('ten at most, and of a librarian run over every note three', async (t) => {
  const { list } = lately(t, Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`lore/N${String(i).padStart(2, '0')}.html`, { writer: ago(1000 + i), librarian: ago(30 - i) }])));
  const notes = await list.list();
  assert.deepEqual(notes.map((n) => `${n.id.slice(5, 8)} ${n.by}`), [
    'N29 librarian', 'N28 librarian', 'N27 librarian',
    'N00 writer', 'N01 writer', 'N02 writer', 'N03 writer', 'N04 writer', 'N05 writer', 'N06 writer',
  ]);
  assert.equal(notes[3]!.at, ago(1000));
});

test('the librarian\'s notes past three are left out where the writer never changed them, however short the list', async (t) => {
  const { ids } = lately(t, { ...Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`lore/S${n}.html`, { librarian: ago(n) }])), 'lore/Mine.html': { writer: ago(50) } });
  assert.deepEqual(await ids(), ['lore/S1.html', 'lore/S2.html', 'lore/S3.html', 'lore/Mine.html']);
});

test('of notes the librarian changed in one commit the same three have a place, in whatever order the disk lists them', async () => {
  const names = ['Tide', 'Coast', 'Moss', 'Kelp', 'Reef'].map((n) => `lore/${n}.html`);
  const listed = async (order: string[]) => {
    const files = { has: () => true, onChange: () => {}, entries: async function* () { for (const id of order) yield { id, mtime: NOW }; } };
    const history = async () => ({ times: new Map(names.map((id) => [id, { librarian: ago(5) }])), open: new Set<string>() });
    return (await new Lately(files as never, history, Promise.resolve(), () => {}).list()).map((n) => n.id);
  };
  const first = ['lore/Coast.html', 'lore/Kelp.html', 'lore/Moss.html'];
  assert.deepEqual([await listed(names), await listed([...names].reverse()), await listed([...names].sort())], [first, first, first]);
});

test('a file older than its commit was last changed at its own date, and one not committed at its own date too', async (t) => {
  const { list, put, date } = lately(t, { 'lore/Tide.html': { writer: ago(5) }, 'lore/Coast.html': { writer: ago(500) } }, { open: ['lore/Coast.html', 'inbox/New.html'] });
  put('inbox/New.html', '<p>x</p>');
  date('lore/Tide.html', ago(300)); date('lore/Coast.html', ago(20)); date('inbox/New.html', ago(10));
  assert.deepEqual((await list.list()).map((n) => [n.id, n.at, n.by]), [
    ['inbox/New.html', ago(10), 'writer'], ['lore/Coast.html', ago(20), 'writer'], ['lore/Tide.html', ago(300), 'writer'],
  ]);
});

test('an edit or a new note through the app is first in the next answer, before any look, and a rename keeps its place', async (t) => {
  const { list, store, ids, history, put } = lately(t, { 'lore/Tide.html': { writer: ago(60) }, 'lore/Coast.html': { writer: ago(90) }, 'lore/Moss.html': { writer: ago(120) } });
  await list.list();
  let go = () => {};
  history.wait = new Promise((resolve) => { go = resolve; }); // no look ends from here on
  await store.write('lore/Moss.html', '<p>x</p>', '<p>y</p>');
  assert.deepEqual(await ids(), ['lore/Moss.html', 'lore/Tide.html', 'lore/Coast.html']);
  await store.create('inbox', 'New.html', '<p>x</p>');
  await store.rename('lore/Coast.html', 'Shore.html', null);
  const notes = await list.list();
  assert.deepEqual(notes.map((n) => n.id), ['inbox/New.html', 'lore/Moss.html', 'lore/Tide.html', 'lore/Shore.html']);
  assert.equal(notes[3]!.at, ago(90));
  put('lore/Later.html', '<p>x</p>');
  await store.announce({ page: 'lore/Tide.html', kind: 'edit', who: 'librarian', before: '', after: '' });
  assert.equal((await list.list()).find((n) => n.id === 'lore/Tide.html')!.by, 'librarian');
  go();
});

test('a note that is gone, or not served, is not listed even before the next look', async (t) => {
  let serves = (_: string) => true;
  const { ids, library, history } = lately(t, { 'lore/Tide.html': { writer: ago(60) }, 'lore/Coast.html': { writer: ago(90) }, 'lore/Moss.html': { writer: ago(95) } }, { serves: (p) => serves(p) });
  assert.equal((await ids()).length, 3);
  history.wait = new Promise(() => {});
  rmSync(path.join(library, 'lore/Tide.html'));
  serves = (p) => p !== 'lore/Coast.html';
  assert.deepEqual(await ids(), ['lore/Moss.html']);
});

test('only the first question waits, and one look at a time follows an answer', async (t) => {
  const { list, ids, history, put } = lately(t, { 'lore/Tide.html': { writer: ago(60) } });
  await ids();
  let go = () => {};
  history.wait = new Promise((resolve) => { go = resolve; });
  history.times!.set('lore/Coast.html', { writer: ago(1) });
  put('lore/Coast.html', '<p>x</p>');
  await ids();
  while (history.looks < 2) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await ids(), ['lore/Tide.html']);
  assert.deepEqual(await ids(), ['lore/Tide.html']);
  assert.equal(history.looks, 2);
  go();
  await list.look();
  assert.deepEqual(await ids(), ['lore/Coast.html', 'lore/Tide.html']);
});

test('files that cannot be read are told of, at the first question and after, and the next one tries again', async (t) => {
  const { store, list, ids, history, logged, log } = lately(t, { 'lore/Tide.html': { writer: ago(60) } });
  let fail: Error | null = new Error('the disk is gone');
  const files = { has: (id: string) => store.has(id), onChange: () => {}, entries: () => { if (fail) throw fail; return store.entries(); } };
  const other = new Lately(files as never, async () => ({ times: new Map(history.times), open: history.open }), Promise.resolve(), log);
  await assert.rejects(other.list(), /the disk is gone/);
  await assert.rejects(other.list(), /the disk is gone/);
  fail = null;
  assert.equal((await other.list()).length, 1);
  await other.look();
  fail = new Error('gone again');
  await other.look().catch(() => {});
  await assert.rejects(other.list(), /gone again/);
  assert.ok(logged('pages.lately: when the notes changed could not be read').length);
  assert.deepEqual([await ids(), (await list.list()).length], [['lore/Tide.html'], 1]);
});

test('a history that cannot be read leaves the files\' dates, with nobody named, and one read before stays; what git said is logged', async (t) => {
  const { list, ids, date, history, lines } = lately(t, { 'lore/Tide.html': { writer: ago(60) }, 'lore/Coast.html': { librarian: ago(5) } });
  date('lore/Tide.html', ago(20)); date('lore/Coast.html', ago(30));
  history.fail = new Error('git status ...: exit 128: fatal: not a git repository');
  assert.deepEqual(await list.list(), [{ id: 'lore/Tide.html', at: ago(20), by: null }, { id: 'lore/Coast.html', at: ago(30), by: null }]);
  assert.match(JSON.stringify(lines.filter((l) => l.message.startsWith('pages.lately: the history could not be read'))), /fatal: not a git repository/);
  await list.look();
  history.fail = null;
  await list.look();
  const known = [{ id: 'lore/Coast.html', at: ago(30), by: 'librarian' }, { id: 'lore/Tide.html', at: ago(60), by: 'writer' }];
  assert.deepEqual(await list.list(), known);
  history.fail = new Error('gone');
  await list.look();
  assert.deepEqual(await list.list(), known);
  assert.equal((await ids()).length, 2);
});

test('a change made while a look runs is not forgotten by it', async (t) => {
  const { list, store, history } = lately(t, { 'lore/Tide.html': { writer: ago(60) }, 'lore/Coast.html': { writer: ago(90) }, 'lore/Moss.html': { writer: ago(95) } });
  await list.list();
  await list.look();
  let go = () => {};
  history.wait = new Promise((resolve) => { go = resolve; });
  const looking = list.look();
  while (history.looks < 3) await new Promise((resolve) => setImmediate(resolve));
  await store.rename('lore/Coast.html', 'Shore.html', null);
  await store.create('lore', 'New.html', '<p>x</p>');
  go(); // it read the files and the history as they were before
  await looking;
  history.wait = new Promise(() => {});
  assert.deepEqual((await list.list()).map((n) => [n.id, n.by]), [['lore/New.html', 'writer'], ['lore/Tide.html', 'writer'], ['lore/Shore.html', 'writer'], ['lore/Moss.html', 'writer']]);
});

test('the first look waits till the history is ready to be read', async (t) => {
  const { store, log, history } = lately(t, { 'lore/Tide.html': { writer: ago(60) } });
  let ready = false;
  let open = () => {};
  const opened = new Promise<void>((resolve) => { open = () => { ready = true; resolve(); }; });
  const list = new Lately(store, async () => (ready ? { times: new Map(history.times), open: history.open } : null), opened, log);
  const asked = list.list();
  await new Promise((resolve) => setTimeout(resolve, 50));
  open();
  assert.deepEqual((await asked).map((n) => n.by), ['writer']);
});

test('a note known only from the cut end of a shallow copy goes by its file\'s date, no later than the cut, and names nobody', async (t) => {
  const { list, date } = lately(t, {
    'lore/Tide.html': { cut: ago(60) }, 'lore/Coast.html': { cut: ago(60) }, 'lore/Moss.html': { cut: ago(60), writer: ago(10) },
    ...Object.fromEntries([1, 2, 3, 4].map((n) => [`lore/S${n}.html`, { cut: ago(60), librarian: ago(n) }])),
  });
  date('lore/Coast.html', ago(90));
  assert.deepEqual((await list.list()).map((n) => [n.id, n.at, n.by]), [
    ...[1, 2, 3].map((n) => [`lore/S${n}.html`, ago(n), 'librarian']), ['lore/Moss.html', ago(10), 'writer'],
    ['lore/S4.html', ago(60), null], ['lore/Tide.html', ago(60), null], ['lore/Coast.html', ago(90), null],
  ]);
});

test('with no history it goes by the files\' dates, names nobody, and has no three', async (t) => {
  const { list, put, date } = lately(t, null);
  for (let i = 0; i < 12; i++) { put(`lore/N${i}.html`, '<p>x</p>'); date(`lore/N${i}.html`, ago(100 + i)); }
  const notes = await list.list();
  assert.deepEqual(notes.map((n) => n.id), Array.from({ length: 10 }, (_, i) => `lore/N${i}.html`));
  assert.deepEqual([...new Set(notes.map((n) => n.by))], [null]);
  assert.deepEqual(notes[0], { id: 'lore/N0.html', at: ago(100), by: null });
  assert.equal(list.dates(), null);
});

test('the dates another list goes by are the same ones, the same map while nothing moved, and there once they are known', async (t) => {
  const { list, store, date } = lately(t, { 'lore/Tide.html': { writer: ago(60) }, 'lore/Coast.html': { writer: ago(90), librarian: ago(30) } });
  assert.equal(list.dates(), null);
  await list.look();
  const dates = list.dates();
  assert.deepEqual(Object.fromEntries(dates!), { 'lore/Tide.html': ago(60), 'lore/Coast.html': ago(30) });
  await list.list();
  await list.look();
  assert.equal(list.dates(), dates);
  await store.write('lore/Tide.html', '<p>x</p>', '<p>y</p>');
  await list.list();
  assert.ok(list.dates()!.get('lore/Tide.html')! >= NOW);
  date('lore/Coast.html', ago(200));
  await list.look();
  assert.equal(list.dates()!.get('lore/Coast.html'), ago(200));
});

test('a start that went wrong elsewhere does not stop the list', async (t) => {
  const { store, log } = lately(t, { 'lore/Tide.html': { writer: ago(60) } });
  const failed = Promise.reject(new Error('a link in .neo'));
  assert.equal((await new Lately(store, async () => null, failed, log).list()).length, 1);
});

test('notes that the history says nothing of are not an empty library', async (t) => {
  const { list, put } = lately(t, {});
  assert.deepEqual(await list.list(), []);
  put('lore/Ignored.html', '<p>x</p>');
  await list.look();
  assert.deepEqual((await list.list()).map((n) => [n.id, n.by]), [['lore/Ignored.html', null]]);
});
