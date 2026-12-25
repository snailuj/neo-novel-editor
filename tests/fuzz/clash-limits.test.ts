// The two clashes over one chapter that are known limits each with a count of its own
// (lib/limits.ts). Each is reached by a script that ends clean but for that count, and has a twin
// for each thing the limit asks for: with that one thing otherwise, the doubling fails.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chapterPath } from './lib/books.ts';
import { failOnce } from './lib/device-disk.ts';
import { wordsIn } from './lib/oracle.ts';
import { clean, limited, played, type Script } from './lib/play.ts';
import { detail, fileOf, readText, type Run } from './lib/run.ts';
import { adds, doubled, last, plants, splits, wordOf } from './lib/scripted.ts';
import { rest, settle } from './lib/settle.ts';
import { sharedBook, tick } from './lib/steps-list.ts';
import { typesAhead } from './lib/steps-trouble.ts';
import { addBlank, look, mergeUp, redo, reopen, savePlace, undo, type Win } from './lib/window.ts';

const limit = { timeout: 120_000 };
const UNDONE = 'Undone-Split-Against-A-Merge';

/** Words of a story: one the split took to the new chapter, one that stayed, one of the chapter above, and the one B typed. */
interface Words { went: string; stayed: string; above: string; typed: string }
type Then = (run: Run, words: Words) => Promise<unknown>;

interface UndoneSplit {
  /** Which is done first: the undo of the split, or the merge of the chapter it made. */
  first?: 'undo' | 'merge';
  /** What the second had heard of the first: nothing, or its device had it and its window had not looked. */
  heard?: boolean;
  /** B types in the new chapter before it runs it up. */
  types?: boolean;
  /** B takes its merge back; or A does it all, and B nothing. */
  back?: boolean; alone?: boolean;
  /** The disk refuses a save of the undo, or of the merge, once: the page above's, which the next flush puts there. */
  stopped?: 'undo' | 'merge';
  then?: Then;
}
/** A splits its last chapter, and both have that. A takes it back, and B runs the new chapter into a blank one it has put above it. */
const undoneSplit = ({ first = 'undo', heard = false, back = false, alone = false, types = false, stopped, then = async () => {} }: UndoneSplit): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A and B have a book open');
  for (const p of await sharedBook(run, A, 'book-a', 2)) { await adds(run, A, p); await adds(run, A, p); }
  await rest(run);
  const w = reopen(run, A, 'book-a')!;
  const id = last(w);
  const made = await splits(w);
  const words = { went: wordsIn(w.pages.get(made)!)[0], stayed: wordsIn(w.pages.get(id)!)[0], above: wordOf(w, 0), typed: '' };
  await rest(run);
  const theirs = alone ? w : reopen(run, B, 'book-a')!;
  const refusing = async (by: Win, at: string, does: () => Promise<unknown>) => {
    const lock = failOnce(fileOf(by.d, chapterPath('book-a', at)), 'rename', 'EBUSY');
    await does();
    assert.equal(lock.stopped(), 1, 'the disk refused a save');
    lock.release();
    await savePlace(by);
  };
  const undoes = async () => {
    const does = async () => { assert.equal(await undo(w), 'split'); detail(run, 'A takes the split back'); };
    if (stopped !== 'undo') { await does(); return; }
    // the undo writes this page too, for a save of it is owed
    typesAhead(w, w.meta.chapterOrder[0]);
    await refusing(w, w.meta.chapterOrder[0], does);
  };
  const merges = async () => {
    if (types) words.typed = typesAhead(theirs, made);
    await addBlank(theirs, theirs.meta.chapterOrder.indexOf(made));
    const above = theirs.meta.chapterOrder[theirs.meta.chapterOrder.indexOf(made) - 1];
    if (stopped === 'merge') await refusing(theirs, above, () => mergeUp(theirs, made)); else await mergeUp(theirs, made);
    detail(run, `${theirs.d.name} runs ${made} into ${above}`);
  };
  const [one, two] = first === 'undo' ? [undoes, merges] : [merges, undoes];
  if (alone) { await undoes(); await redo(w); await merges(); } else {
    await one();
    if (heard) { await rest(run); assert.equal(readText(fileOf(B, chapterPath('book-a', made))), null, 'the file is gone from B\'s disk'); }
    await two();
  }
  if (back) assert.equal(await undo(theirs), 'merge');
  await rest(run);
  await then(run, words);
  await settle(run);
};
/** One word more than the story makes: before the settle, or once it is over. It goes on A's first page, but one that never changed chapters goes on its own, for only there is it counted. */
const planted = async (o: UndoneSplit, which: keyof Words, late = false) => {
  let word = '';
  const out = await doubled(() => word, undoneSplit({ ...o, then: async (run, words) => {
    word = words[which];
    if (late) await settle(run);
    await plants(run, which === 'stayed' ? run.ledger.written.get(word)! : chapterPath('book-a', reopen(run, run.world.devices.A, 'book-a')!.meta.chapterOrder[0]), word);
  } }));
  assert.equal(out.said.match(/Doubled-Words step/g)!.length, 1, out.said);
  return out;
};

test(`${UNDONE}, a known limit: one device takes a split back, and the other, not having heard, runs the new chapter into the one above it`, limit, async () => {
  for (const first of ['undo', 'merge'] as const) await limited(UNDONE, undoneSplit({ first }));
});
test(`${UNDONE}: and when that merge is taken back`, limit, () => limited(UNDONE, undoneSplit({ back: true })));
test(`${UNDONE}: the second had heard of the split being taken back, though its window had not looked: the same doubling fails`, limit, async () => {
  const out = await played(undoneSplit({ heard: true }), null);
  assert.deepEqual([out.classes, out.limits], [['Doubled-Words'], []], out.said);
});
test(`${UNDONE}: one device alone does all of it: clean, and a word doubled there fails`, limit, async () => {
  await clean(undoneSplit({ alone: true }), null);
  assert.deepEqual((await planted({ alone: true }, 'went')).limits, []);
});
test(`${UNDONE} covers the words of the new chapter alone: one that stayed in the old one doubled there fails, and one of the chapter above`, limit, async () => {
  for (const first of ['undo', 'merge'] as const) for (const which of ['stayed', 'above'] as const) assert.deepEqual((await planted({ first }, which)).limits, [UNDONE]);
});
test(`${UNDONE} covers what both had in it: one the other device typed there, which no undo brought back, fails when it is doubled`, limit, async () => {
  assert.ok(!(await planted({ types: true }, 'typed')).limits.includes(UNDONE));
});
test(`${UNDONE}: a word that stands three times fails, before the settle or after it`, limit, async () => {
  assert.deepEqual((await planted({}, 'went')).limits, []);
  assert.deepEqual((await planted({}, 'went', true)).limits, [UNDONE]);
});
test(`${UNDONE}: a save of either was refused, so what stands twice is Half-Saved-Undo-Doubles or Refused-Merge-Leaves-A-Chapter-That-Returns, and fails`, limit, async () => {
  for (const first of ['undo', 'merge'] as const) for (const stopped of ['undo', 'merge'] as const) {
    const out = await played(undoneSplit({ first, stopped }), null);
    assert.ok(out.classes.includes('Doubled-Words') && !out.limits.includes(UNDONE), out.said);
  }
});
