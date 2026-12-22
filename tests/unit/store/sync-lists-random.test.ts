import assert from 'node:assert/strict';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { startServer, tempHoard } from '../server/support.ts';
import { faulty, type Fault, type Faulty } from './sync-support.ts';

// Random histories of one book on two or three devices: chapters added, written in, deleted,
// restored and moved, with lost requests, lost answers, crashes and edits made while an answer
// is on its way. It runs against the server in this tree, so it covers one that merges stale
// saves (Clashes-Merge-By-Paragraph) as soon as that is in.
//
// Once everything is sent, whatever happened:
// - the devices and the server hold the same files, and nothing waits;
// - the book lists each chapter file once, and no chapter without a file;
// - a word typed is on the server, in a kept copy, or in a chapter someone deleted;
// - a chapter deleted on purpose, and not written in or restored by anyone, is gone.
//
// NEO_LIST_SEEDS=from-to runs other seeds; a failure prints its seed and history.

const [FROM, TO] = (process.env.NEO_LIST_SEEDS ?? '1-24').split('-').map(Number);
const BOOK = 'book-a/book.json';
const chapter = (id: string) => `book-a/chapters/${id}.html`;

function rng(seed: number): () => number {
  let a = seed * 7919;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

interface Seen { deleted: number; restored: number; faults: number; crashes: number; clashes: number; waited: number }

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
  let n = 0;

  type Book = { id: string; title: string; chapterOrder: string[]; removedChapters?: string[]; chapterTitles?: Record<string, string> };
  const book = (d: Faulty): Book => JSON.parse(d.read(BOOK)!);
  /** As the app's saveMeta does: what left the list is named in removedChapters. */
  const save = (d: Faulty, order: string[], more: Partial<Book> = {}) => {
    const was = book(d);
    const removed = [...(was.removedChapters ?? []), ...was.chapterOrder].filter((c, i, all) => !order.includes(c) && all.indexOf(c) === i);
    const { removedChapters: _, ...rest } = was;
    return d.write(BOOK, JSON.stringify({ ...rest, ...more, chapterOrder: order, ...(removed.length ? { removedChapters: removed } : {}) }, null, 2));
  };
  const word = (c: string) => { n += 1; typed.set(`w${n}x`, c); return `w${n}x`; };
  const here = (d: Faulty) => book(d).chapterOrder.filter((c) => d.read(chapter(c)) !== null);

  const local: Record<string, (d: Faulty) => Promise<string | null>> = {
    async add(d) {
      n += 1;
      const c = `c${n}${name(d)}`;
      const order = book(d).chapterOrder;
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
      if (!c || book(d).chapterOrder.length < 2) return null;
      texts.set(c, d.read(chapter(c))!);
      for (const [w, at] of typed) if (at === c) excused.add(w);
      deleted.add(c); seen.deleted += 1;
      const order = book(d).chapterOrder.filter((x) => x !== c);
      const fileFirst = int(4) === 0;
      if (fileFirst) await d.remove(chapter(c));
      await save(d, order);
      if (!fileFirst) await d.remove(chapter(c));
      return c;
    },
    async restore(d) {
      const c = pick([...texts.keys()].filter((x) => !book(d).chapterOrder.includes(x)));
      if (!c) return null;
      touched.add(c); seen.restored += 1;
      // its file may be here still, with newer words, when only the list let it go
      await d.write(chapter(c), `${d.read(chapter(c)) ?? texts.get(c)}${int(2) ? `<p>${word(c)}</p>` : ''}`);
      await save(d, [...book(d).chapterOrder, c]);
      return c;
    },
    async move(d) { const order = book(d).chapterOrder; order.push(...order.splice(0, 1)); await save(d, order); return order.join(); },
    async title(d) { await save(d, book(d).chapterOrder, { title: `T${n}` }); return null; },
  };
  const act = async (d: Faulty, during = false) => {
    const what = pick(['add', 'edit', 'edit', 'delete', 'delete', 'restore', 'restore', 'move', 'title']);
    said.push(`${name(d)} ${what} ${await local[what](d) ?? ''}${during ? ' (while an answer was on its way)' : ''}`);
  };

  const [first] = devices;
  await first.write(BOOK, JSON.stringify({ id: 'book-a', title: 'A', chapterOrder: [] }));
  for (let i = 0; i < 3; i += 1) await local.add(first);
  for (const d of [...devices, ...devices]) await d.sync.tick();
  for (const d of devices) d.sync.saveIndex();

  for (let i = 0; i < 26; i += 1) {
    const d = pick(devices);
    clock += int(5000);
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
    } else if (k < 0.95) { said.push(`${name(d)} index saved`); d.sync.saveIndex(); } else { said.push(`${name(d)} crash`); d.crash(); seen.crashes += 1; }
  }
  for (const d of devices) d.faults.length = 0;
  const settle = async () => { for (let i = 0; i < 4; i += 1) for (const d of devices) await d.sync.tick(); };
  await settle();
  const chaptersOf = (files: Record<string, string>) => Object.keys(files).filter((p) => p.startsWith('book-a/chapters/')).map((p) => path.basename(p, '.html')).sort();
  if (chaptersOf(first.files()).join() !== [...book(first).chapterOrder].sort().join()) seen.waited += 1;
  clock += 11 * 60_000; // longer than a list or a delete is waited for
  await settle();

  const server: Record<string, string> = {};
  for (const c of tree.changes(0, 100_000).changes) if (c.version !== null) server[c.path] = (await tree.read(c.path)).bytes.toString('utf8');
  const kept = devices.flatMap((d) => d.clashes().map(([, , text]) => text ?? '')).join(' ');
  const told = `seed ${seed}:\n  ${said.join('\n  ')}\n`;
  for (const d of devices) {
    assert.deepEqual(d.sync.pending(), [], `${name(d)} still waits. ${told}`);
    assert.deepEqual(d.files(), server, `${name(d)} and the server differ. ${told}`);
    seen.clashes += d.clashes().length;
  }
  assert.deepEqual([...JSON.parse(server[BOOK]).chapterOrder].sort(), chaptersOf(server), `the list and the files differ. ${told}`);
  const all = Object.values(server).join(' ');
  for (const [w, c] of typed) assert.ok(excused.has(w) || all.includes(w) || kept.includes(w), `${w}, typed in ${c}, is gone. ${told}`);
  for (const c of deleted) if (!touched.has(c)) assert.ok(!(chapter(c) in server), `${c} was deleted and came back. ${told}`);
}

test('random histories of a book end with its list and its chapter files in step on every device', async (t) => {
  const seen: Seen = { deleted: 0, restored: 0, faults: 0, crashes: 0, clashes: 0, waited: 0 };
  for (let seed = FROM; seed <= TO; seed += 1) await t.test(`seed ${seed}`, (s) => history(s, seed, seen));
  t.diagnostic(JSON.stringify(seen));
  if (TO - FROM > 20) for (const k of ['deleted', 'restored', 'faults', 'crashes', 'clashes'] as const) assert.ok(seen[k] > 0, `no history had any ${k}`);
});
