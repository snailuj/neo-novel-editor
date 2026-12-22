// Faults the open window's random steps found that are none of the twelve in round-four.test.ts,
// each as a short script. As there, a test stays green while its fault is in the product and
// goes red once it is fixed: `fails([...])` then becomes `clean(`. The window itself is
// lib/window.ts, written after app/*.js: a fix made there has to be made in it too. The twin has nothing of the
// other device's in the way, and ends clean today.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chapterPath } from './lib/books.ts';
import { clean, fails, type Script } from './lib/play.ts';
import { changeOn, detail, type Run } from './lib/run.ts';
import { settle } from './lib/settle.ts';
import { addChapter, sharedBook, tick } from './lib/steps-list.ts';
import { chaptersIn, deleteChapter, mergeUp, reopen, split, type Win } from './lib/window.ts';
import type { Device } from './lib/world.ts';

const limit = { timeout: 120_000 };
const pages = (w: Win) => chaptersIn(w).map((id) => chapterPath(w.book, id));
const adds = async (run: Run, d: Device, p: string) =>
  detail(run, `${d.name}: ${await changeOn(run, d, p, (before, mint) => ({ name: 'new paragraph', after: `${before}<p>${mint()}</p>` }))} in ${p}`);

interface Story {
  /** What B does once both have the book. */
  theirs?(run: Run, w: Win): Promise<unknown>;
  /** A has it on its disk, and its window has not looked; or A has not heard of it. */
  pulled: boolean;
  mine(w: Win): Promise<unknown>;
}

/** A's window opens on two chapters of two paragraphs; B writes; A's window acts on what it holds. */
const story = ({ theirs, pulled, mine }: Story): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A has a book open that B has too');
  for (const p of await sharedBook(run, A, 'book-a', 2)) { await adds(run, A, p); await adds(run, A, p); }
  await settle(run);
  const w = reopen(run, A, 'book-a')!;
  const held = w.meta.chapterOrder.join();
  await theirs?.(run, w);
  await tick(run, B);
  if (pulled) await tick(run, A);
  assert.equal(w.meta.chapterOrder.join(), held, 'the window has not looked');
  detail(run, 'A acts in its window');
  await mine(w);
  await settle(run);
};

const last = (w: Win) => chaptersIn(w).at(-1)!;
/** The last paragraph goes to a chapter of its own. */
async function splits(w: Win): Promise<void> {
  const id = last(w);
  const at = w.pages.get(id)!.lastIndexOf('<p>');
  assert.ok(at > 0);
  await split(w, id, [w.pages.get(id)!.slice(0, at), w.pages.get(id)!.slice(at)]);
}
const deletes = (w: Win) => deleteChapter(w, last(w));
const merges = (w: Win) => mergeUp(w, last(w));
const typesIn = (which: number) => (run: Run, w: Win) => adds(run, run.world.devices.B, pages(w).at(which)!);
const addsAChapter = (run: Run) => addChapter(run, run.world.devices.B, 'book-a');

test('twin: with nothing of the other device\'s in the way a split, a merge and a delete end clean', limit, async () => {
  for (const mine of [splits, merges, deletes]) await clean(story({ pulled: true, mine }), null);
});

// app/saving.js:1329: the look a held-back save makes finds the chapter's file still there, takes it for the other device's, and lists it again
test('Held-Back-Delete-Lists-It-Again: a chapter goes while the other device\'s new one has not been looked at', limit, async () => {
  await fails(['Deleted-Chapter-Back'], story({ theirs: addsAChapter, pulled: true, mine: deletes }), null);
  await fails(['Deleted-Chapter-Back', 'Doubled-Words'], story({ theirs: addsAChapter, pulled: true, mine: merges }), null);
});

// src/store/fs-store.ts:492: a chapter's file goes with no look at what it holds by now
test('Unseen-Words-Deleted: a chapter goes with words the other device wrote in it, on this disk and not in this window', limit, async () => {
  for (const mine of [deletes, merges]) await fails(['Lost-Words'], story({ theirs: typesIn(-1), pulled: true, mine }), null);
});

test('Split-Of-A-Changed-Chapter-Doubles: the other device has written in the chapter that is split, heard of or not', limit, async () => {
  for (const pulled of [true, false]) await fails(['Doubled-Words'], story({ theirs: typesIn(-1), pulled, mine: splits }), null);
});

test('Split-Of-A-Changed-Chapter-Doubles, and loses nothing when a chapter of the other device\'s holds the list\'s save back', limit, () =>
  fails(['Doubled-Words'], story({ theirs: async (run, w) => { await typesIn(-1)(run, w); await addsAChapter(run); }, pulled: true, mine: splits }), null));

test('Merge-Of-A-Changed-Chapter-Doubles: the other device has written, unheard, in the chapter that is run into the one above', limit, () =>
  fails(['Doubled-Words'], story({ theirs: typesIn(-1), pulled: false, mine: merges }), null));
