import assert from 'node:assert/strict';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { startServer, tempHoard } from '../server/support.ts';
import { createSyncedStore } from '../../../src/store/synced-store.ts';
import type { BookMeta, TakenMeta } from '../../../src/store/types.ts';
import { harness } from './support.ts';
import { faulty, type Fault, type Faulty } from './sync-support.ts';

// Random histories of one book on two or three devices: chapters added, written in, deleted,
// restored and moved, with lost requests, lost answers, crashes and edits made while an answer
// is on its way, and with the clock passing the time a list or a delete is waited for. In half of
// the histories every change goes through an open window, played as app/saving.js and app/undo.js
// have it: it writes its own idea of the book, which is as old as its last look, and undoing a
// split takes the new chapter's file away. It runs against the server in this tree, so it covers one that merges stale
// saves (Clashes-Merge-By-Paragraph) as soon as that is in.
//
// Once everything is sent, whatever happened:
// - the devices and the server hold the same files, and nothing waits;
// - the book lists each chapter file once, but for one it names as taken out, and no chapter without a file;
// - a word typed is on the server, in a kept copy, or in a chapter someone deleted;
// - a chapter deleted, or split off and undone, and not written in or restored by anyone, is gone from the book;
// - an open window that looks has the server's list.
//
// NEO_LIST_SEEDS=from-to runs other seeds; a failure prints its seed and history.

const [FROM, TO] = (process.env.NEO_LIST_SEEDS ?? '1-24').split('-').map(Number);
const BOOK = 'book-a/book.json';
const chapter = (id: string) => `book-a/chapters/${id}.html`;

function rng(seed: number): () => number {
  let a = seed * 7919;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

interface Seen { deleted: number; restored: number; faults: number; crashes: number; clashes: number; waited: number; undone: number; refused: number; stale: number }

async function history(t: TestContext, seed: number, seen: Seen): Promise<void> {
  const next = rng(seed);
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T>(list: readonly T[]): T => list[int(list.length)];
  const { client, tree } = await startServer(t, tempHoard(t));
  let clock = Date.now();
  const devices: Faulty[] = Array.from({ length: 2 + (int(3) === 0 ? 1 : 0) }, () => faulty(t, client.url, { now: () => clock }));
  const said: string[] = [];
  const name = (d: Faulty) => 'ABC'[devices.indexOf(d)];
  const typed = new Map<string, string>(); // word -> chapter
  const excused = new Set<string>(); // words that were in a chapter when it was deleted
  const deleted = new Set<string>();
  const touched = new Set<string>(); // written in or restored, by anyone, or made by a save that went astray
  const texts = new Map<string, string>();
  const undone = new Set<string>(); // split off, and the split taken back
  let n = 0;

  type Book = { id: string; title: string; chapterOrder: string[]; removedChapters?: string[]; chapterTitles?: Record<string, string> };
  const book = (d: Faulty): Book => JSON.parse(d.read(BOOK)!);

  interface Undo { order: string[]; files: [string, string][]; split?: string; half?: string }
  interface Window { book: Book; savedSig: string; savedOrder: string[]; taken: TakenMeta; known: Set<string>; undo: Undo | null }
  const windows = new Map<Faulty, Window>();
  const windowed = seed % 2 === 0;
  const store = (d: Faulty) => { let s = stores.get(d.sync); if (!s) stores.set(d.sync, s = createSyncedStore(harness({ dir: d.root }).store, d.sync)); return s; };
  const stores = new Map<object, ReturnType<typeof createSyncedStore>>();
  const sig = (b: Book) => JSON.stringify([b.title, b.chapterOrder, b.removedChapters ?? []]);
  const take = (meta: Book): TakenMeta => { n += 1; return { key: `k${n}`, text: JSON.stringify(meta) }; };
  const namedAsRemoved = (b: Book, was: string[]) => {
    const removed = [...(b.removedChapters ?? []), ...was].filter((c, i, all) => !b.chapterOrder.includes(c) && all.indexOf(c) === i);
    if (removed.length) b.removedChapters = removed; else delete b.removedChapters;
  };
  const open = async (d: Faulty) => {
    const meta = (await store(d).readBookMeta('book-a')) as unknown as Book;
    windows.set(d, { book: structuredClone(meta), savedSig: sig(meta), savedOrder: meta.chapterOrder, taken: take(meta), known: new Set(meta.chapterOrder), undo: null });
  };
  /** The window's look at the disk (refreshFromDisk). */
  const look = async (d: Faulty) => {
    const w = windows.get(d)!;
    const meta = (await store(d).readBookMeta('book-a')) as unknown as Book;
    if (sig(meta) !== w.savedSig) {
      const mine = sig(w.book) !== w.savedSig;
      const gone = new Set(meta.removedChapters ?? []);
      const order = mine ? [...w.book.chapterOrder] : meta.chapterOrder.filter((c) => !(w.book.removedChapters?.includes(c) && d.read(chapter(c)) === null));
      const other = mine ? meta.chapterOrder : w.book.chapterOrder;
      other.forEach((c, i) => {
        if (order.includes(c) || (mine && w.savedOrder.includes(c) && w.book.removedChapters?.includes(c)) || d.read(chapter(c)) === null || (!mine && gone.has(c))) return;
        const prev = other.slice(0, i).reverse().find((x) => order.includes(x));
        order.splice(prev ? order.indexOf(prev) + 1 : 0, 0, c);
      });
      if (!mine || order.length !== w.book.chapterOrder.length) {
        w.undo = null;
        if (mine) { w.book.chapterOrder = order; w.book.removedChapters = [...new Set([...(w.book.removedChapters ?? []), ...gone])]; namedAsRemoved(w.book, []); } else {
          w.book = { ...structuredClone(meta), chapterOrder: order };
          namedAsRemoved(w.book, []);
          w.taken = take(meta); w.savedSig = sig(meta); w.savedOrder = [...meta.chapterOrder];
        }
      }
    }
    for (const c of meta.chapterOrder) w.known.add(c);
  };
  /** The window's save (saveMeta). */
  const saveWindow = async (d: Faulty, again = false): Promise<void> => {
    const w = windows.get(d)!;
    namedAsRemoved(w.book, w.savedOrder);
    for (const c of w.book.chapterOrder) w.known.add(c);
    if (JSON.stringify(book(d).chapterOrder) !== JSON.stringify(w.savedOrder)) seen.stale += 1;
    const sent = structuredClone(w.book);
    const stamp = await store(d).writeBookMeta('book-a', sent as unknown as BookMeta, [...w.known], w.taken);
    if (typeof stamp !== 'string') { seen.refused += 1; if (!again) { await look(d); await saveWindow(d, true); } return; }
    w.savedSig = sig(sent); w.savedOrder = [...sent.chapterOrder];
  };
  /** The book as the hand on this device sees it: the window's, or the file. */
  const shown = (d: Faulty): Book => windows.get(d)?.book ?? book(d);
  /** As the app's saveMeta does: what left the list is named in removedChapters. */
  const save = (d: Faulty, order: string[], more: Partial<Book> = {}) => {
    const w = windows.get(d);
    if (w) { Object.assign(w.book, more, { chapterOrder: order }); return saveWindow(d); }
    const was = book(d);
    const removed = [...(was.removedChapters ?? []), ...was.chapterOrder].filter((c, i, all) => !order.includes(c) && all.indexOf(c) === i);
    const { removedChapters: _, ...rest } = was;
    return d.write(BOOK, JSON.stringify({ ...rest, ...more, chapterOrder: order, ...(removed.length ? { removedChapters: removed } : {}) }, null, 2));
  };
  const word = (c: string) => { n += 1; typed.set(`w${n}x`, c); return `w${n}x`; };
  const here = (d: Faulty) => shown(d).chapterOrder.filter((c) => d.read(chapter(c)) !== null);

  const remember = (d: Faulty, files: [string, string][] = [], split?: string, half?: string) => { const w = windows.get(d); if (w) w.undo = { order: [...w.book.chapterOrder], files, split, half }; };

  const local: Record<string, (d: Faulty) => Promise<string | null>> = {
    async add(d) {
      n += 1;
      const c = `c${n}${name(d)}`;
      const order = [...shown(d).chapterOrder];
      order.splice(int(order.length + 1), 0, c);
      const text = `<p>${word(c)}</p>`;
      const listFirst = int(3) === 0;
      if (listFirst) await save(d, order);
      await d.write(chapter(c), text);
      if (!listFirst) await save(d, order);
      return c;
    },
    async edit(d) {
      const c = pick(here(d));
      if (!c) return null;
      touched.add(c);
      await d.write(chapter(c), `${d.read(chapter(c))}<p>${word(c)}</p>`);
      return c;
    },
    async delete(d) {
      const c = pick(here(d));
      if (!c || shown(d).chapterOrder.length < 2) return null;
      const text = d.read(chapter(c))!;
      texts.set(c, text);
      remember(d, [[c, text]]);
      for (const [w, at] of typed) if (at === c || text.includes(w)) excused.add(w);
      deleted.add(c); seen.deleted += 1;
      const order = shown(d).chapterOrder.filter((x) => x !== c);
      const fileFirst = !windowed && int(4) === 0;
      if (fileFirst) await d.remove(chapter(c));
      await save(d, order);
      if (!fileFirst) await d.remove(chapter(c));
      return c;
    },
    async restore(d) {
      const c = pick([...texts.keys()].filter((x) => !shown(d).chapterOrder.includes(x)));
      if (!c) return null;
      touched.add(c); seen.restored += 1;
      // its file may be here still, with newer words, when only the list let it go
      await d.write(chapter(c), `${d.read(chapter(c)) ?? texts.get(c)}${int(2) ? `<p>${word(c)}</p>` : ''}`);
      await save(d, [...shown(d).chapterOrder, c]);
      return c;
    },
    async move(d) { const order = [...shown(d).chapterOrder]; remember(d); order.push(...order.splice(0, 1)); await save(d, order); return order.join(); },
    async title(d) { await save(d, shown(d).chapterOrder, { title: `T${n}` }); return null; },
    // three Enters in the middle of a chapter: its second half becomes the next chapter
    async split(d) {
      const c = pick(here(d).filter((x) => d.read(chapter(x))!.split('</p>').length > 2));
      if (!c) return null;
      const text = d.read(chapter(c))!;
      const at = text.indexOf('</p>') + 4;
      n += 1;
      const s = `s${n}${name(d)}`;
      const order = [...shown(d).chapterOrder];
      remember(d, [[c, text]], s, text.slice(0, at));
      order.splice(order.indexOf(c) + 1, 0, s);
      await d.write(chapter(s), text.slice(at));
      await save(d, order);
      touched.add(c);
      await d.write(chapter(c), text.slice(0, at));
      return `${c} ${s}`;
    },
    // Ctrl+Z, of a split, a delete or a move
    async undo(d) {
      const w = windows.get(d);
      const u = w?.undo;
      if (!w || !u || (u.split && d.read(chapter(u.files[0][0])) !== u.half)) return null;
      w.undo = null;
      for (const [c, text] of u.files) { touched.add(c); if (u.split || d.read(chapter(c)) === null) await d.write(chapter(c), text); }
      if (u.split) undone.add(u.split);
      seen.undone += 1;
      await save(d, u.order);
      // the chapter split off goes with its file; what was typed in it since is in Darlings
      const off = u.split === undefined ? null : d.read(chapter(u.split));
      if (off !== null && !shown(d).chapterOrder.includes(u.split!)) {
        for (const w of typed.keys()) if (off.includes(w)) excused.add(w);
        await d.remove(chapter(u.split!));
      }
      return u.order.join();
    },
  };
  const act = async (d: Faulty, during = false) => {
    // most undos come right after what they undo
    const what = windows.get(d)?.undo && int(2) ? 'undo' : pick(['add', 'edit', 'edit', 'delete', 'delete', 'restore', 'restore', 'move', 'title', ...(windowed ? ['split', 'split', 'split', 'edit', 'undo'] : [])]);
    said.push(`${name(d)} ${what} ${await local[what](d) ?? ''}${during ? ' (while an answer was on its way)' : ''}`);
  };

  const [first] = devices;
  await first.write(BOOK, JSON.stringify({ id: 'book-a', title: 'A', chapterOrder: [] }));
  for (let i = 0; i < 3; i += 1) await local.add(first);
  for (const d of [...devices, ...devices]) await d.sync.tick();
  for (const d of devices) { d.sync.saveIndex(); if (windowed) await open(d); }

  for (let i = 0; i < 26; i += 1) {
    const d = pick(devices);
    clock += int(5000);
    if (int(12) === 0) { clock += 11 * 60_000; said.push('eleven minutes pass'); }
    if (windowed && int(10) === 0) { await look(d); said.push(`${name(d)} looks`); }
    const k = next();
    if (k < 0.5) await act(d);
    else if (k < 0.62) {
      const fault: Fault = { kind: pick(['lost', 'lost', 'drop', 'during'] as const), call: pick(['put', 'put', 'remove', 'get', 'changes'] as const), run: () => act(d, true) };
      d.faults.push(fault); seen.faults += 1;
      said.push(`${name(d)} next ${fault.call}: ${fault.kind}`);
      // a new chapter's save that goes astray can land again after another device deleted it
      if (fault.call === 'put' && fault.kind === 'lost') for (const p of d.sync.pending()) touched.add(path.basename(p, '.html'));
    } else if (k < 0.9) {
      const how = pick(['tick', 'tick', 'push', 'pull'] as const);
      if (d.faults.some((f) => f.call === 'put' && f.kind === 'lost')) for (const p of d.sync.pending()) touched.add(path.basename(p, '.html'));
      said.push(`${name(d)} ${how}`);
      await d.sync[how]();
    } else if (k < 0.95) { said.push(`${name(d)} index saved`); d.sync.saveIndex(); } else { said.push(`${name(d)} crash`); d.crash(); if (windowed) await open(d); seen.crashes += 1; }
  }
  for (const d of devices) d.faults.length = 0;
  const settle = async () => { for (let i = 0; i < 4; i += 1) for (const d of devices) await d.sync.tick(); };
  await settle();
  const chaptersOf = (files: Record<string, string>) => Object.keys(files).filter((p) => p.startsWith('book-a/chapters/')).map((p) => path.basename(p, '.html')).sort();
  if (chaptersOf(first.files()).join() !== [...book(first).chapterOrder].sort().join()) seen.waited += 1;
  clock += 11 * 60_000; // longer than a list or a delete is waited for
  await settle();
  if (windowed) for (let i = 0; i < 3; i += 1) for (const d of devices) { await look(d); if (sig(windows.get(d)!.book) !== windows.get(d)!.savedSig) await saveWindow(d); await settle(); }

  const server: Record<string, string> = {};
  for (const c of tree.changes(0, 100_000).changes) if (c.version !== null) server[c.path] = (await tree.read(c.path)).bytes.toString('utf8');
  const kept = devices.flatMap((d) => d.clashes().map(([, , text]) => text ?? '')).join(' ');
  const told = `seed ${seed}:\n  ${process.env.NEO_LIST_LOGS ? devices.map((d) => d.logs.join("\n")).join("\n====\n") : ""}${said.join('\n  ')}\n`;
  for (const d of devices) {
    assert.deepEqual(d.sync.pending(), [], `${name(d)} still waits. ${told}`);
    assert.deepEqual(Object.fromEntries(Object.entries(d.files()).filter(([p]) => !p.endsWith('.bak') && p !== '_catalog.txt')), server, `${name(d)} and the server differ. ${told}`);
    seen.clashes += d.clashes().length;
  }
  const end: Book = JSON.parse(server[BOOK]);
  // a server that merges lists can leave a chapter another device put back in both: listed counts
  const takenOut = (end.removedChapters ?? []).filter((c) => !end.chapterOrder.includes(c));
  assert.deepEqual([...end.chapterOrder].sort(), chaptersOf(server).filter((c) => !takenOut.includes(c)), `the list and the files differ. ${told}`);
  for (const [d, w] of windows) assert.deepEqual(w.book.chapterOrder, end.chapterOrder, `${name(d)}'s window has another list. ${told}`);
  const all = Object.values(server).join(' ');
  for (const [w, c] of typed) assert.ok(excused.has(w) || all.includes(w) || kept.includes(w), `${w}, typed in ${c}, is gone. ${told}`);
  for (const c of deleted) if (!touched.has(c)) assert.ok(!(chapter(c) in server), `${c} was deleted and came back. ${told}`);
  for (const c of undone) if (!touched.has(c) && !deleted.has(c)) assert.ok(!end.chapterOrder.includes(c), `the split that made ${c} was undone, and it came back. ${told}`);
}

test('random histories of a book end with its list and its chapter files in step on every device', async (t) => {
  const seen: Seen = { deleted: 0, restored: 0, faults: 0, crashes: 0, clashes: 0, waited: 0, undone: 0, refused: 0, stale: 0 };
  for (let seed = FROM; seed <= TO; seed += 1) await t.test(`seed ${seed}`, (s) => history(s, seed, seen));
  t.diagnostic(JSON.stringify(seen));
  if (TO - FROM > 20) for (const k of ['deleted', 'restored', 'faults', 'crashes', 'clashes', 'undone', 'stale'] as const) assert.ok(seen[k] > 0, `no history had any ${k}`);
});
