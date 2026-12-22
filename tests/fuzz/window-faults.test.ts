// Faults the open window's random steps found that are none of the twelve in round-four.test.ts,
// each as a short script. As there, a test stays green while its fault is in the product and
// goes red once it is fixed: `fails([...])` then becomes `clean(`. The window itself is
// lib/window.ts, written after app/*.js: a fix made there has to be made in it too. The twin has nothing of the
// other device's in the way, and ends clean today.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chapterPath } from './lib/books.ts';
import { wordsIn } from './lib/oracle.ts';
import { clean, fails, limited, played, type Script } from './lib/play.ts';
import { changeOn, detail, fileOf, mintFor, readText, writeText, type Run } from './lib/run.ts';
import { rest, settle } from './lib/settle.ts';
import { addChapter, sharedBook, tick } from './lib/steps-list.ts';
import { chaptersIn, deleteChapter, look, mergeUp, reopen, split, typeIn, undo, type Win } from './lib/window.ts';
import type { Device } from './lib/world.ts';

const limit = { timeout: 120_000 };
const [SPLIT, MERGE] = ['Split-Of-A-Changed-Chapter-Doubles', 'Merge-Of-A-Changed-Chapter-Doubles'] as const;
const pages = (w: Win) => chaptersIn(w).map((id) => chapterPath(w.book, id));
const adds = async (run: Run, d: Device, p: string) =>
  detail(run, `${d.name}: ${await changeOn(run, d, p, (before, mint) => ({ name: 'new paragraph', after: `${before}<p>${mint()}</p>` }))} in ${p}`);

interface Story {
  /** What B does once both have the book. */
  theirs?(run: Run, w: Win): Promise<unknown>;
  /** A has it on its disk, and its window has not looked; or A has not heard of it. */
  pulled: boolean;
  /** A opens the book again after B wrote. */
  reopens?: boolean;
  mine(w: Win): Promise<unknown>;
}

/** A's window opens on two chapters of two paragraphs; B writes; A's window acts on what it holds. */
const story = ({ theirs, pulled, reopens, mine }: Story): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A has a book open that B has too');
  for (const p of await sharedBook(run, A, 'book-a', 2)) { await adds(run, A, p); await adds(run, A, p); }
  await settle(run);
  let w = reopen(run, A, 'book-a')!;
  const held = w.meta.chapterOrder.join();
  await theirs?.(run, w);
  await tick(run, B);
  if (pulled) await tick(run, A);
  if (reopens) w = reopen(run, A, 'book-a')!;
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

/** A deletes a chapter; B writes in another; A's window looks, and then the delete is taken back. */
const undoAfterALook = (typed: boolean): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A has a book open that B has too');
  const [first, second] = await sharedBook(run, A, 'book-a', 2);
  await settle(run);
  const w = reopen(run, A, 'book-a')!;
  await deleteChapter(w, chaptersIn(w)[1]);
  detail(run, `A deletes ${second}`);
  if (typed) { const id = chaptersIn(w)[0]; await typeIn(w, id, `${w.pages.get(id)!}<p>${mintFor(run, 'A')()}</p>`); detail(run, 'A types'); }
  await tick(run, A);
  await tick(run, B);
  await adds(run, B, first);
  await tick(run, B);
  await tick(run, A);
  await look(w);
  assert.match(w.pages.get(chaptersIn(w)[0])!, /wB/, 'the look took B\'s words in');
  assert.equal(w.undo.length, 1);
  await undo(w);
  detail(run, 'A looks, and takes its delete back');
  await settle(run);
};

// app/undo.js:178: with nothing typed since, the undo takes what the look brought in (app/saving.js:1442) for the action's own doing, and puts the old page over it
test('Undo-Drops-Adopted-Words: a window takes in the other device\'s words, and an undo of something else takes them out', limit, () =>
  fails(['Lost-Words'], undoAfterALook(false), null));
test('twin: something typed after the action, the undo leaves the other device\'s words alone', limit, () => clean(undoAfterALook(true), null));

test('Split-Of-A-Changed-Chapter-Doubles, a known limit: the other device has written in the chapter that is split, heard of or not', limit, async () => {
  for (const pulled of [true, false]) await limited(SPLIT, story({ theirs: typesIn(-1), pulled, mine: splits }));
});

test('Split-Of-A-Changed-Chapter-Doubles, and loses nothing when a chapter of the other device\'s holds the list\'s save back', limit, () =>
  limited(SPLIT, story({ theirs: async (run, w) => { await typesIn(-1)(run, w); await addsAChapter(run); }, pulled: true, mine: splits })));

test('Merge-Of-A-Changed-Chapter-Doubles, a known limit: the other device has written, unheard, in the chapter that is run into the one above', limit, () =>
  limited(MERGE, story({ theirs: typesIn(-1), pulled: false, mine: merges })));

test('a known limit holds when all copies have met since, and only the window has not looked', limit, () =>
  limited(SPLIT, story({ theirs: async (run, w) => { await typesIn(-1)(run, w); await rest(run); }, pulled: true, mine: splits })));

test('a known limit holds when the window was opened before the words came, and all copies have met since', limit, () =>
  limited(SPLIT, story({ theirs: typesIn(-1), pulled: false, reopens: true, mine: async (w) => { await rest(w.run); await splits(w); } })));

// the same cause a moment later: the limit covers only what had been written when the window acted, so this fails, and says what to look at
test('a chapter written in by the other device just after it was split fails, and the violation says so', limit, async () => {
  const out = await doubled(() => 'w[A-Z0-9]+[a-z]', story({ pulled: false, mine: async (w) => {
    const { B } = w.run.world.devices;
    await splits(w);
    await adds(w.run, B, pages(w).at(-2)!);
    await tick(w.run, B);
  } }));
  assert.match(out.said, /\(B wrote in \S+ after it was split or merged at step \d+\)/);
  assert.deepEqual(out.limits, []);
});

test('a known limit holds when the window was opened after the other device wrote, still unheard', limit, () =>
  limited(SPLIT, story({ theirs: async (run, w) => { await typesIn(-1)(run, w); }, pulled: false, reopens: true, mine: splits })));

/** Puts a word on the page `p` once more, as a fault would: no writer did it. */
async function plants(run: Run, p: string, word: string): Promise<void> {
  const { A } = run.world.devices;
  await A.sync.write([''], () => writeText(fileOf(A, p), `${readText(fileOf(A, p))!}<p>${word}</p>`));
  detail(run, `${word} is planted in ${p}`);
}
/** A word of the chapter the split takes, and one of the chapter above it. */
const wordOf = (w: Win, which: number) => wordsIn(w.pages.get(chaptersIn(w).at(which)!)!).at(-1)!;
const doubled = async (word: () => string, script: Script) => {
  const out = await played(script, null);
  assert.deepEqual(out.classes, ['Doubled-Words'], out.said);
  assert.match(out.said, new RegExp(`Doubled-Words step \\d+: ${word()} `), 'the planted word is the one told of');
  return out;
};

test('a word doubled outside the chapter that was split fails, though the same split doubles others', limit, async () => {
  let word = '';
  const out = await doubled(() => word, story({ theirs: typesIn(-1), pulled: false, mine: async (w) => {
    word = wordOf(w, 0);
    const p = pages(w)[0];
    await splits(w);
    await plants(w.run, p, word);
  } }));
  assert.deepEqual(out.limits, [SPLIT]);
  assert.equal(out.said.match(/Doubled-Words step/g)!.length, 1);
});

test('a word doubled in a chapter that was split fails when the other device wrote nowhere, or in another chapter', limit, async () => {
  for (const theirs of [undefined, typesIn(0)]) {
    let word = '';
    const out = await doubled(() => word, story({ theirs, pulled: true, mine: async (w) => {
      word = wordOf(w, -1);
      const p = pages(w).at(-1)!;
      await splits(w);
      await plants(w.run, p, word);
    } }));
    assert.deepEqual(out.limits, []);
  }
});

test('an undone split that comes back fails, though the chapter was changed when it was split', limit, async () => {
  for (const settles of [false, true]) {
    const out = await played(story({ theirs: typesIn(-1), pulled: false, mine: async (w) => {
      await splits(w);
      if (settles) await settle(w.run);
      assert.ok(w.undo.length, 'the window still has its history');
      await undo(w);
    } }), null);
    // after a settle the undo may also meet Undo-Drops-Adopted-Words, which is not what is asked here
    assert.deepEqual(out.classes.filter((c) => c !== 'Lost-Words'), ['Doubled-Words', 'Undone-Chapter-Listed'], out.said);
    assert.deepEqual(out.limits, settles ? [SPLIT] : [], out.said);
  }
});

test('a held-back merge that lists its chapter again fails, though the other device has written in it', limit, async () => {
  const out = await played(story({ theirs: async (run, w) => { await typesIn(-1)(run, w); await addsAChapter(run); }, pulled: true, mine: merges }), null);
  assert.deepEqual([out.classes, out.limits], [['Doubled-Words'], []], out.said);
});
