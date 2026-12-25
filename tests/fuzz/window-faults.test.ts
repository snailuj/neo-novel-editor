// Faults the open window's random steps found that are none of the twelve in round-four.test.ts,
// each as a short script. A fixed one has to end clean, with the classes it gave before over it;
// one still in the product is `fails([...])`, which goes red once it is fixed and then becomes
// `clean(`. The window itself is lib/window.ts, written after app/*.js: a fix made there has to
// be made in it too. The twin has nothing of the other device's in the way.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LATEST } from './lib/actions.ts';
import { chapterPath } from './lib/books.ts';
import { failOnce, lockFile } from './lib/device-disk.ts';
import { wrote } from './lib/gone.ts';
import { wordsIn } from './lib/oracle.ts';
import { clean, fails, limited, played, type Script } from './lib/play.ts';
import { changeOn, detail, fileOf, mintFor, readText, writeText, type Run } from './lib/run.ts';
import { rest, settle } from './lib/settle.ts';
import { addChapter, deleteChapter as deleteOn, restoreChapter, sharedBook, tick, tickLosing } from './lib/steps-list.ts';
import { typesAhead } from './lib/steps-trouble.ts';
import { refuses } from './lib/steps-undo.ts';
import { closes } from './lib/window-leave.ts';
import { sidePath, type SideName } from './lib/window-sides.ts';
import { addBlank, chaptersIn, deleteChapter, deleteToDarlings, footnoteOut, look, mergeUp, redo, reopen, savePlace, split, stick, typeAhead, typeIn, undo, type Win } from './lib/window.ts';
import type { Device } from './lib/world.ts';
import { runHistory } from './sync-history.ts';

const limit = { timeout: 120_000 };
const [SPLIT, MERGE] = ['Split-Of-A-Changed-Chapter-Doubles', 'Merge-Of-A-Changed-Chapter-Doubles'] as const;
const BOTH = 'Both-Act-On-One-Chapter-Doubles';
const TWIN = 'Twin-Chapter-Doubles-What-Is-Written-On';
const [SPLIT_LATE, MERGE_LATE] = ['Late-Write-In-A-Split-Chapter-Doubles', 'Late-Write-In-A-Merged-Chapter-Doubles'] as const;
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
function cutAtEnd(w: Win, id: string): [string, string] {
  const at = w.pages.get(id)!.lastIndexOf('<p>');
  assert.ok(at > 0);
  return [w.pages.get(id)!.slice(0, at), w.pages.get(id)!.slice(at)];
}
const splitAt = (w: Win, id: string) => split(w, id, cutAtEnd(w, id));
const splits = (w: Win) => splitAt(w, last(w));
const splits0 = (w: Win) => splitAt(w, chaptersIn(w)[0]);
const deletes = (w: Win) => deleteChapter(w, last(w));
const merges = (w: Win) => mergeUp(w, last(w));
const typesIn = (which: number) => (run: Run, w: Win) => adds(run, run.world.devices.B, pages(w).at(which)!);
const addsAChapter = (run: Run) => addChapter(run, run.world.devices.B, 'book-a');

test('twin: with nothing of the other device\'s in the way a split, a merge and a delete end clean', limit, async () => {
  for (const mine of [splits, merges, deletes]) await clean(story({ pulled: true, mine }), null);
});

const acts = [['delete', deletes], ['merge', merges]] as const;

// was Deleted-Chapter-Back, and for the merge Doubled-Words too
// the fix is in app/saving.js lookAtDisk, so what turns this red is `restructure` in lib/window.ts without it, and no older src/
for (const [name, does] of acts) {
  test(`Held-Back-Delete-Lists-It-Again: a chapter goes by a ${name} while the other device's new one has not been looked at`, limit, () =>
    clean(story({ theirs: addsAChapter, pulled: true, mine: async (w) => {
      const id = last(w);
      await does(w);
      assert.ok(w.meta.chapterOrder.some((c) => c.startsWith('cB')), 'the save was held back, and the window looked');
      assert.ok(!w.meta.chapterOrder.includes(id));
    } }), null));
}

// was Lost-Words
for (const [name, does] of acts) {
  test(`Unseen-Words-Deleted: a chapter goes by a ${name} with words the other device wrote in it, on this disk and not in this window`, limit, () =>
    clean(story({ theirs: typesIn(-1), pulled: true, mine: async (w) => {
      const p = pages(w).at(-1)!;
      const unseen = wordsIn(readText(fileOf(w.d, p))!).filter((x) => !w.pages.get(last(w))!.includes(x));
      assert.equal(unseen.length, 1, 'the disk has a word the window lacks');
      await does(w);
      assert.equal(readText(fileOf(w.d, p)), null, 'the file went');
    } }), null));
}

/** B's window does something and A splits another chapter; B's device has the split, and its window has not looked when it undoes, or has. */
const undoesUnlooked = ({ looks, splits: does }: { looks: boolean; splits: boolean }): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. B has a book open that A has too');
  const [first] = await sharedBook(run, A, 'book-a', 2);
  await adds(run, A, first);
  await adds(run, A, first);
  await rest(run);
  const w = reopen(run, B, 'book-a')!;
  await deleteChapter(w, last(w));
  await typeIn(w, last(w), `${w.pages.get(last(w))!}<p>${mintFor(run, 'B')()}</p>`);
  detail(run, 'B deletes the last chapter, and types in the first');
  await rest(run);
  const theirs = reopen(run, A, 'book-a')!;
  if (does) await splits(theirs);
  await tick(run, A);
  await tick(run, B);
  if (looks) await look(w);
  if (w.undo.length) { await undo(w); detail(run, 'B takes its delete back'); }
  await settle(run);
};
// was Doubled-Words. takeBack in app/undo.js leaves out a page the undo does not change
test('Undo-Writes-Old-Pages: a window that has not looked undoes something else, and the chapter the other device split is whole again beside its second half', limit, () =>
  clean(undoesUnlooked({ looks: false, splits: true }), null));
test('twin: the window has looked, or nothing was split', limit, async () => {
  await clean(undoesUnlooked({ looks: true, splits: true }), null);
  await clean(undoesUnlooked({ looks: false, splits: false }), null);
});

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

test('a known limit holds when the window was opened after the other device wrote, still unheard', limit, () =>
  limited(SPLIT, story({ theirs: async (run, w) => { await typesIn(-1)(run, w); }, pulled: false, reopens: true, mine: splits })));

/** B changes the last chapter in a way no new word shows; A opens the book again, having heard of that or not, and acts on the chapter. */
interface Unheard { does(w: Win): Promise<unknown>; mine(w: Win): Promise<unknown>; heard: boolean; then?(w: Win, theirs: Win): Promise<unknown> }
const unheard = ({ does, mine, heard, then = async () => {} }: Unheard): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A and B have a book open');
  for (const p of await sharedBook(run, A, 'book-a', 2)) for (let n = 0; n < 3; n += 1) await adds(run, A, p);
  await rest(run);
  const theirs = reopen(run, B, 'book-a')!;
  await does(theirs);
  // what is on a page alone goes nowhere, however often the devices meet
  if (heard) { await savePlace(theirs); await rest(run); }
  const w = reopen(run, A, 'book-a')!;
  detail(run, `A opens the book, having ${heard ? '' : 'not '}heard of what B did`);
  await mine(w);
  await tick(run, A);
  await tick(run, B);
  await look(theirs);
  await then(w, theirs);
  await settle(run);
};
const typesAheadLast = async (w: Win) => { typesAhead(w, last(w)); await rest(w.run); };
const deletesAndPutsBack = async (w: Win) => { await deletes(w); assert.equal(await undo(w), 'delete'); };
/** On the chapter B split, which is not the last any more once A has heard. */
const mergesSecond = (w: Win) => mergeUp(w, chaptersIn(w)[1]);
const unheardChanges = [
  { why: 'words moved by a split', does: splits, mine: mergesSecond, name: MERGE },
  { why: 'words not saved yet', does: typesAheadLast, mine: splits, name: SPLIT },
  { why: 'a delete taken back', does: deletesAndPutsBack, mine: merges, name: MERGE },
] as const;
for (const { why, does, mine, name } of unheardChanges) {
  test(`Unheard-Change-Not-Counted: the other device's change was ${why}, and what a split or a merge doubles over it is a known limit`, limit, () =>
    limited(name, unheard({ does, mine, heard: false })));
  test(`twin: ${why}, and this device had heard of it: clean, and a word doubled there fails`, limit, async () => {
    await clean(unheard({ does, mine, heard: true }), null);
    let word = '';
    const out = await doubled(() => word, unheard({ does, mine: async (w) => { word = wordOf(w, 1); await mine(w); }, heard: true, then: async (w) => {
      const at = pages(w).find((p) => !readText(fileOf(w.d, p))!.includes(word)) ?? pages(w)[0];
      await plants(w.run, at, word);
    } }));
    assert.deepEqual(out.limits, []);
  });
}

/** B runs the last chapter into the one above it and sends that; A splits the one above, having heard of it or not. */
const mergesAndSends = async (w: Win) => { await merges(w); await tick(w.run, w.d); };
/** The same merge, taken back before it was sent: the file held what the server has, and A had not heard of B's. */
const doesTheSameThenSplits = async (w: Win) => {
  const above = chapterPath(w.book, chaptersIn(w)[0]);
  await merges(w);
  assert.equal(readText(fileOf(w.d, above)), w.run.gone.heard.text('server', above), 'the file is the server\'s, by chance');
  assert.equal(await undo(w), 'merge');
  await splits0(w);
};
test('Unheard-Change-Not-Counted: a device that made the same change itself, unsent, has not heard of the other\'s', limit, async () => {
  const out = await played(unheard({ does: mergesAndSends, mine: doesTheSameThenSplits, heard: false }), null);
  assert.deepEqual(out.classes, [], out.said);
  assert.ok(out.limits.includes(SPLIT), out.limits.join());
});
test('twin: it had heard of the merge: clean, and a word doubled there fails', limit, async () => {
  await clean(unheard({ does: mergesAndSends, mine: splits0, heard: true }), null);
  let word = '';
  const out = await doubled(() => word, unheard({ does: mergesAndSends, mine: async (w) => { word = wordOf(w, 0); await splits0(w); }, heard: true, then: (w) => plants(w.run, pages(w)[0], word) }));
  assert.deepEqual(out.limits, []);
});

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

/** A splits its last chapter, over a change of B's it has not heard of or over none; once all have met it deletes a chapter that has the word that went, and puts it back, once or again: the old one, or with none doubled the new one. */
const putsBackSplit = ({ doubles, times = 1 }: { doubles: boolean; times?: number }, then: (w: Win, word: string) => Promise<unknown> = async () => {}): Script => story({ theirs: doubles ? typesIn(-1) : undefined, pulled: false, mine: async (w) => {
  const { run } = w;
  const { A } = run.world.devices;
  const [old, word] = [pages(w).at(-1)!, wordOf(w, -1)];
  const p = chapterPath('book-a', await splits(w));
  await settle(run);
  assert.equal(readText(fileOf(A, old))!.includes(word), doubles, 'whether it stands in the old chapter too');
  const goes = doubles ? old : p;
  for (let n = 0; n < times; n += 1) {
    await deleteOn(run, A, goes);
    await settle(run);
    await restoreChapter(run, A, goes, 'same');
    await settle(run);
  }
  assert.ok(readText(fileOf(A, goes))!.includes(word), 'it is back');
  await then(reopen(run, A, 'book-a')!, word);
} });
test('a chapter whose words a known limit left in another too is deleted and put back: each stands there once more, however often it is done', limit, async () => {
  for (const times of [1, 2]) await limited(SPLIT, putsBackSplit({ doubles: true, times }));
});
test('and no more than that: a third copy fails, and so does a second of a word that stood nowhere else when it was put back', limit, async () => {
  for (const [doubles, times] of [[true, 1], [true, 2], [false, 1]] as const) {
    let word = '';
    const out = await doubled(() => word, putsBackSplit({ doubles, times }, async (w, x) => { word = x; await plants(w.run, pages(w)[0], x); }));
    assert.deepEqual(out.limits, doubles ? [SPLIT] : []);
    assert.equal(out.said.match(/Doubled-Words step/g)!.length, 1);
  }
});

/** What the undo took out is put back by a fault: the chapter a split made has its file, and is in the list. */
async function relists(run: Run, id: string, text: string): Promise<void> {
  const { A } = run.world.devices;
  const list = fileOf(A, 'book-a/book.json');
  await A.sync.write([''], () => {
    writeText(fileOf(A, chapterPath('book-a', id)), text);
    const book = JSON.parse(readText(list)!) as { chapterOrder: string[]; removedChapters?: string[] };
    writeText(list, JSON.stringify({ ...book, chapterOrder: [...book.chapterOrder, id], removedChapters: book.removedChapters?.filter((c) => c !== id) }));
  });
  detail(run, `${id} is planted, its file and in the list`);
}

/** An action the disk stops at book.json: the chapter is out of A's window, and its file stays. The next flush saves the list, and a fault names the chapter again. */
const stoppedAndBack = (does: (w: Win) => Promise<unknown>, comesBack: boolean): Script => story({ pulled: false, mine: async (w) => {
  if (does === undo) await splits(w);
  const id = last(w);
  const text = w.pages.get(id)!;
  await rest(w.run);
  const lock = lockFile(fileOf(w.d, 'book-a/book.json'), 'EBUSY');
  await does(w);
  lock.release();
  assert.ok(lock.stopped() > 0 && !w.meta.chapterOrder.includes(id) && readText(fileOf(w.d, chapterPath('book-a', id))) !== null, 'the list was refused, and the file stayed');
  await savePlace(w);
  if (comesBack) await relists(w.run, id, text);
} });
test('a chapter whose taking out was stopped half way, and that comes back into the list, is told of by what took it out', limit, async () => {
  const ways = [
    [merges, 'Merged-Chapter-Listed', 'was run into the one above it'], [deletes, 'Deleted-Chapter-Back', 'was deleted by A'], [undo, 'Undone-Chapter-Listed', 'was taken out by an undo'],
  ] as const;
  for (const [does, name, why] of ways) {
    await clean(stoppedAndBack(does, false), null);
    const { said } = await played(stoppedAndBack(does, true), null);
    const told = said.split('\n').filter((line) => /^(?:Merged|Deleted|Undone)-Chapter-/.test(line));
    assert.equal(told.length, 1, said);
    assert.ok(told[0].startsWith(`${name} step `) && told[0].includes(` ${why}, nobody`), told[0]);
  }
});

/** A splits, B having written in the chapter or not; all copies meet, or not; A takes the split back, and a fault lists its chapter again, or not. */
const splitTakenBack = ({ theirs, settles, comesBack }: { theirs: boolean; settles: boolean; comesBack: boolean }): Script => story({ theirs: theirs ? typesIn(-1) : undefined, pulled: false, mine: async (w) => {
  await splits(w);
  const made = last(w);
  if (settles) await settle(w.run);
  const text = w.pages.get(made)!;
  assert.equal(await undo(w), 'split');
  assert.equal(readText(fileOf(w.d, chapterPath('book-a', made))), null, 'the undo deleted the file');
  if (comesBack) await relists(w.run, made, text);
} });
test('an undone split stays undone, and one that comes back fails, though the chapter was changed when it was split', limit, async () => {
  for (const at of [{ theirs: true, settles: false }, { theirs: false, settles: false }, { theirs: false, settles: true }]) {
    await clean(splitTakenBack({ ...at, comesBack: false }), null);
    const out = await played(splitTakenBack({ ...at, comesBack: true }), null);
    assert.deepEqual([out.classes, out.limits], [['Doubled-Words', 'Undone-Chapter-Listed'], []], out.said);
  }
});
test('once the words written in it have come, a split is not taken back: the undo gives up, and the words stay', limit, () =>
  limited(SPLIT, story({ theirs: typesIn(-1), pulled: false, mine: async (w) => {
    const id = last(w);
    await splits(w);
    const made = last(w);
    await rest(w.run);
    assert.ok(w.undo.length, 'the window has not looked');
    assert.equal(await undo(w), null, 'the undo gives up');
    assert.equal(w.run.events.undoesGivenUp, 1);
    assert.ok(w.meta.chapterOrder.includes(made));
    const [theirs] = wordsIn(w.pages.get(id)! + w.pages.get(made)!).filter((x) => x.startsWith('wB'));
    assert.ok(theirs, 'their word is on the page');
  } })));

// was Doubled-Words
test('a held-back merge does not list its chapter again, though the other device has written in it', limit, () =>
  clean(story({ theirs: async (run, w) => { await typesIn(-1)(run, w); await addsAChapter(run); }, pulled: true, mine: async (w) => {
    await merges(w);
    assert.ok(w.meta.chapterOrder.some((id) => id.startsWith('cB')), 'the save was held back, and the window looked');
  } }), null));

/** B writes in the chapter A's window has just split or merged. */
const writesAfter = async (w: Win, p: string) => {
  const { B } = w.run.world.devices;
  await adds(w.run, B, p);
  await tick(w.run, B);
};
/** B has pulled what A did to `p`. */
async function hears(w: Win): Promise<void> {
  const { A, B } = w.run.world.devices;
  const list = () => readText(fileOf(B, 'book-a/book.json'));
  const before = list();
  await tick(w.run, A);
  await tick(w.run, B);
  assert.notEqual(list(), before, 'B has the new list');
}

test('a known limit holds for a write the other device makes just after the split or the merge, before it hears of it', limit, async () => {
  for (const [name, does] of [[SPLIT_LATE, splits], [MERGE_LATE, merges]] as const) {
    await limited(name, story({ pulled: false, mine: async (w) => { const p = pages(w).at(-1)!; await does(w); await writesAfter(w, p); } }));
  }
});

test('and for one made in the new chapter of a split that is undone, heard of or not', limit, async () => {
  const undoesOver = (before: boolean) => story({ pulled: false, mine: async (w) => {
    await splits(w);
    await hears(w);
    const p = pages(w).at(-1)!;
    if (before) await writesAfter(w, p);
    await undo(w);
    if (!before) await writesAfter(w, p);
  } });
  await limited('Undone-Split-Of-A-Changed-Chapter-Doubles', undoesOver(true));
  await limited('Late-Write-In-An-Undone-Split-Doubles', undoesOver(false));
});

/** A splits; B's device hears of it, by a pull or a whole settle; then B types in its window, which has looked since or not. */
const typesInOld = (o: { settles: boolean; looks: boolean }, then: (w: Win, word: string) => Promise<void> = async () => {}) => story({ pulled: false, mine: async (w) => {
  const id = last(w);
  const word = wordOf(w, -1);
  const theirs = reopen(w.run, w.run.world.devices.B, 'book-a')!;
  await splits(w);
  // a settle lets only some windows look
  if (o.settles) await settle(w.run); else await hears(w);
  if (o.looks) await look(theirs);
  assert.equal(theirs.pages.get(id)!.includes(word), !o.looks, 'the page is the whole one until the window looks');
  await typeIn(theirs, id, `${theirs.pages.get(id)!}<p>${mintFor(w.run, 'B')()}</p>`);
  detail(w.run, 'B types in its window');
  await then(w, word);
} });

test('and for one the other device\'s window makes on the whole page, its device having pulled the split and it not having looked', limit, () =>
  limited(SPLIT_LATE, typesInOld({ settles: false, looks: false })));

test('and when a settle came between, which that window did not look in', limit, async () => {
  const deaf = (script: Script): Script => async (run) => { const { chance } = run.rng; run.rng.chance = () => false; try { await script(run); } finally { run.rng.chance = chance; } };
  await limited(SPLIT_LATE, deaf(typesInOld({ settles: true, looks: false })));
});

test('once that window has looked the limit is over: its typing is clean, and a word doubled there fails', limit, async () => {
  for (const settles of [false, true]) {
    await clean(typesInOld({ settles, looks: true }), null);
    let word = '';
    const out = await doubled(() => word, typesInOld({ settles, looks: true }, async (w, moved) => {
      word = moved;
      await tick(w.run, w.run.world.devices.B);
      await tick(w.run, w.run.world.devices.A);
      await plants(w.run, pages(w).at(-2)!, word);
    }));
    assert.deepEqual(out.limits, []);
  }
});

/** A splits its last chapter, or runs it into the one above; B, having heard of that or not, sends the chapter to Darlings and takes that back. */
interface SentAndBack { does(w: Win): Promise<unknown>; heard?: boolean; then?(w: Win, words: { inIt: string; above: string }): Promise<unknown> }
const sentAndBack = ({ does, heard: hasHeard = false, then = async () => {} }: SentAndBack): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A and B have a book open');
  for (const p of await sharedBook(run, A, 'book-a', 2)) { await adds(run, A, p); await adds(run, A, p); }
  await rest(run);
  const [w, theirs] = [reopen(run, A, 'book-a')!, reopen(run, B, 'book-a')!];
  const id = last(w);
  const words = { inIt: wordOf(w, -1), above: wordOf(w, 0) };
  await does(w);
  if (hasHeard) { await rest(run); await look(theirs); }
  assert.equal(theirs.pages.get(id)?.includes(words.inIt), !hasHeard, 'B still has the chapter as it was, or has heard');
  await deleteToDarlings(theirs, id);
  await tick(run, B);
  assert.equal(await undo(theirs), 'delete');
  detail(run, `B sends ${id} to Darlings, and takes that back`);
  // the server has let the chapter go by both, so B's is a new one there
  await tick(run, A);
  await tick(run, B);
  await then(w, words);
  await settle(run);
};
// B's own list lacks the chapter as the undo writes it again, which says nothing of what B has heard
test('and for a chapter the other device sent to Darlings and put back, not having heard of the merge', limit, () => limited(MERGE_LATE, sentAndBack({ does: merges })));
// put back as it was, it is the very version A split, whose save goes over it
test('twin: not having heard of a split nothing is doubled', limit, () => clean(sentAndBack({ does: splits }), null));
test('twin: it had heard of the split: clean, and a word doubled there fails', limit, async () => {
  await clean(sentAndBack({ does: splits, heard: true }), null);
  let word = '';
  const out = await doubled(() => word, sentAndBack({ does: splits, heard: true, then: async (w, { inIt }) => { word = inIt; await plants(w.run, pages(w)[0], word); } }));
  assert.deepEqual(out.limits, []);
});
test('and it covers the words of that chapter alone, up to the next settle: one of the chapter above fails, and so does one of it doubled again later', limit, async () => {
  for (const which of ['above', 'inIt'] as const) {
    let word = '';
    const out = await doubled(() => word, sentAndBack({ does: merges, then: async (w, words) => {
      word = words[which];
      if (which === 'inIt') await settle(w.run); else await rest(w.run);
      await plants(w.run, pages(w)[0], word);
    } }));
    assert.deepEqual(out.limits, [MERGE_LATE]);
    assert.equal(out.said.match(/Doubled-Words step/g)!.length, 1);
  }
});

/** A splits its last chapter; B's device gets the new list and chapter first, and B's window looks. The shortened chapter comes then, and B types on its page, which is the whole one unless it looks again. */
const typesOnHalfHeard = (looks: boolean, then: (w: Win, word: string) => Promise<unknown> = async () => {}): Script => story({ pulled: false, mine: async (w) => {
  const { A, B } = w.run.world.devices;
  const [id, p, word] = [last(w), pages(w).at(-1)!, wordOf(w, -1)];
  const theirs = reopen(w.run, B, 'book-a')!;
  const made = await splits(w);
  await tick(w.run, A);
  B.link.wall = { path: p, on: 'get', answer: () => ({ status: 503, body: '<h1>Not now</h1>' }) };
  await tick(w.run, B);
  await look(theirs);
  B.link.wall = null;
  await tick(w.run, B);
  if (looks) await look(theirs);
  assert.ok(theirs.meta.chapterOrder.includes(made), 'B\'s window lists the new chapter');
  assert.equal(readText(fileOf(B, p))!.includes(word), false, 'the shortened one is on B\'s disk');
  assert.equal(theirs.pages.get(id)!.includes(word), !looks, 'and on its page once it has looked');
  await typeIn(theirs, id, `${theirs.pages.get(id)!}<p>${mintFor(w.run, 'B')()}</p>`);
  detail(w.run, `B types in ${id}`);
  await then(w, word);
} });
test('and for one typed on the whole page by a window that lists the new chapter, and has not read the shortened one', limit, () => limited(SPLIT_LATE, typesOnHalfHeard(false)));
test('twin: it has read that too: clean, and a word doubled there fails', limit, async () => {
  await clean(typesOnHalfHeard(true), null);
  let word = '';
  const out = await doubled(() => word, typesOnHalfHeard(true, async (w, moved) => { word = moved; await rest(w.run); await plants(w.run, pages(w)[0], word); }));
  assert.deepEqual(out.limits, []);
});
test('twin: a page that never had the words that went doubles none of them: one doubled there fails, though its writer had not heard of the split', limit, async () => {
  let word = '';
  const out = await doubled(() => word, story({ pulled: false, mine: async (w) => {
    const p = pages(w).at(-1)!;
    word = typesAhead(w, last(w));
    await splits(w);
    assert.ok(!readText(fileOf(w.run.world.devices.B, p))!.includes(word), 'B never had it');
    await writesAfter(w, p);
    await rest(w.run);
    await plants(w.run, pages(w)[0], word);
  } }));
  assert.deepEqual(out.limits, []);
});

/** A runs its last chapter into the one above; B's device gets the longer chapter before the list, so its book has the words twice, and B types in the one that is to go. */
const typesInMerged = (types: boolean): Script => story({ pulled: false, mine: async (w) => {
  const { A, B } = w.run.world.devices;
  const [above, p] = pages(w).slice(-2);
  const word = wordOf(w, -1);
  await merges(w);
  await tick(w.run, A);
  B.link.wall = { path: 'book-a/book.json', on: 'get', answer: () => ({ status: 503, body: '<h1>Not now</h1>' }) };
  await tick(w.run, B);
  B.link.wall = null;
  assert.ok([above, p].every((at) => readText(fileOf(B, at))?.includes(word)), 'B has it in both');
  if (types) await typesIn(-1)(w.run, reopen(w.run, B, 'book-a')!);
} });
test('one that has both a merged chapter and the page its words went to is covered by no limit: what it doubles by writing there fails', limit, async () => {
  const out = await played(typesInMerged(true), null);
  assert.deepEqual([out.classes, out.limits], [['Doubled-Words'], []], out.said);
});
test('twin: it writes nothing', limit, () => clean(typesInMerged(false), null));

// was Doubled-Words, by each of the two ways above; played as before the latest kinds of step came, by which they were found
for (const seed of [100294, 100144]) {
  test(`seed ${seed} ends clean`, limit, async () => { const { violations } = await runHistory(seed, { without: LATEST }); assert.deepEqual(violations, []); });
}

test('a write the other device makes after hearing of the split or the merge is not covered: clean by itself, and a word doubled there fails and says so', limit, async () => {
  for (const does of [splits, merges]) {
    for (const planted of [false, true]) {
      let word = '';
      const script = story({ pulled: false, mine: async (w) => {
        const p = pages(w).at(-1)!;
        word = wordOf(w, -1);
        await does(w);
        await hears(w);
        // the merged chapter has no page left to write in: B writes in the one it went to, and would in its own
        if (does === splits) await writesAfter(w, p); else { wrote(w.run.gone, p, 'B', 'edit'); await writesAfter(w, pages(w)[0]); }
        await tick(w.run, w.run.world.devices.A);
        if (planted) await plants(w.run, pages(w)[0], word);
      } });
      if (!planted) { await clean(script, null); continue; }
      const out = await doubled(() => word, script);
      assert.match(out.said, /\(B wrote in \S+ after it was split or merged at step \d+\)/);
      assert.deepEqual(out.limits, []);
    }
  }
});

test('a word lost under a known limit fails, though the limit covers it', limit, async () => {
  for (const does of [splits, merges]) {
    let word = '';
    const out = await played(story({ pulled: false, mine: async (w) => {
      const p = pages(w).at(-1)!;
      word = wordOf(w, -1);
      await does(w);
      await writesAfter(w, p);
      await rest(w.run);
      const { A } = w.run.world.devices;
      let taken = 0;
      await A.sync.write([''], () => {
        for (const at of new Set([p, ...pages(w)])) {
          const text = readText(fileOf(A, at));
          if (text?.includes(word)) { writeText(fileOf(A, at), text.replaceAll(word, '')); taken += 1; }
        }
      });
      assert.equal(taken, 2, 'it stood twice');
      assert.ok(w.run.limits.marks.has(word), 'the limit covers it');
      detail(w.run, `${word} is taken out of every page by nobody`);
    } }), null);
    assert.deepEqual(out.classes, ['Lost-Words'], out.said);
    assert.match(out.said, new RegExp(`Lost-Words step \\d+: ${word},`));
  }
});

/** A deletes a chapter B writes in unheard, so it goes back on the list. A hears of that by the answer to a list of its own, and the line may go before the chapter's file comes. */
const putBackBeforeItCame = ({ typed, cut }: { typed: boolean; cut: boolean }): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A has a book open that B has too');
  await sharedBook(run, A, 'book-a', 3);
  const w = reopen(run, A, 'book-a')!;
  const id = last(w);
  if (typed) await typesIn(-1)(run, w);
  await deletes(w);
  detail(run, `A deletes ${id}`);
  for (const d of [A, B, B]) await tick(run, d);
  await adds(run, A, pages(w)[0]);
  await look(w);
  await splits0(w);
  if (cut) assert.equal(await tickLosing(run, A, 'drop-after', 'put', chapterPath('book-a', chaptersIn(w)[1]), false), true, 'the line went');
  else await tick(run, A);
  await savePlace(w);
  await look(w);
  assert.equal(w.meta.chapterOrder.includes(id), typed && !cut, 'whether the window has the chapter again');
  await settle(run);
};
// app/saving.js lookAtDisk leaves out a chapter taken out here whose file is empty or not there, and the next save says so to every device
test('Put-Back-Chapter-Dropped-Before-It-Came: a deleted chapter the other device wrote in is listed again, and this window looks before its file is there', limit, () =>
  fails(['Hidden-Words', 'Unlisted-Chapter'], putBackBeforeItCame({ typed: true, cut: true }), null));
test('twin: the file came with the list, or nothing was written in the chapter', limit, async () => {
  await clean(putBackBeforeItCame({ typed: true, cut: false }), null);
  await clean(putBackBeforeItCame({ typed: false, cut: true }), null);
});

/** An action, and its undo while the disk refuses the save of a chapter it changes once; then the writer types on, or closes the book. */
const undoRefused = ({ does, page, refused = true, then }: { does: (w: Win) => Promise<unknown>; page: number; refused?: boolean; then(w: Win): Promise<unknown> }): Script => async (run) => {
  const { A } = run.world.devices;
  run.steps.push('1. A has a book open');
  for (const p of await sharedBook(run, A, 'book-a', 2)) await adds(run, A, p);
  await rest(run);
  const w = reopen(run, A, 'book-a')!;
  await does(w);
  const lock = refused ? failOnce(fileOf(A, chapterPath('book-a', w.undo.at(-1)!.order.at(page)!)), 'rename', 'EBUSY') : null;
  detail(run, 'A undoes it');
  const order = w.undo.at(-1)!.order.join();
  assert.ok(await undo(w), 'the undo went ahead');
  assert.equal(w.meta.chapterOrder.join(), order, 'the book is on the page as it was before the action');
  if (lock) assert.equal(lock.stopped(), 1, 'the disk refused a save of the undo');
  lock?.release();
  await then(w);
  await settle(run);
};
const typesOn = (which: number) => async (w: Win) => { typesAhead(w, [...w.meta.chapterOrder].at(which)!); await savePlace(w); };
const splitsAndTypes = async (w: Win) => { await splits(w); typesAhead(w, last(w)); };
const typesAndUndoesClosed = async (w: Win) => { await splitsAndTypes(w); await closes(w); };
/** The action, and every copy has heard of it: one that had not would bring the file back. */
const heard = (does: (w: Win) => Promise<unknown>) => async (w: Win) => { await does(w); await rest(w.run); };
// each was Refused-Save-Stops-An-Undo-Half-Way, and gave what stands beside it
const refusals = [
  { why: 'a split, and the first chapter is typed in', does: splits, page: -1, then: typesOn(-2) }, // Hidden-Words
  { why: 'a merge, and the chapter that came back is typed in', does: merges, page: 0, then: typesOn(-1) }, // Doubled-Words
  { why: 'a split, and the chapter made whole is typed in', does: splits, page: -1, then: typesOn(-1) }, // Lost-Words
  { why: 'a split, and the window splits again, types on and is closed', does: splits, page: -1, then: typesAndUndoesClosed }, // Lost-Words
  { why: 'a split typed in since, and the window is closed', does: splitsAndTypes, page: -1, then: closes }, // Lost-Words
  // was Put-Back-Chapter-Never-Written: Lost-Words and Missing-Chapter
  { why: 'a delete, and the window is closed', does: heard(deletes), page: -1, then: closes },
  { why: 'a merge, and the window is closed', does: heard(merges), page: 0, then: closes },
];
for (const { why, does, page, then } of refusals) {
  test(`a save of an undo is refused once, and the undo goes on: ${why}`, limit, () => clean(undoRefused({ does, page, then }), 'windowUndoes'));
  test(`twin: ${why}, with no save refused`, limit, () => clean(undoRefused({ does, page, then, refused: false }), 'windowUndoes'));
}

/** B writes at the end of a chapter and A at its start; A saves over B's words, which become a chapter of their own, and B writes on or not. */
const writesOnAfterTwin = ({ on = true, then = async () => {} }: { on?: boolean; then?(w: Win, theirs: string): Promise<void> }): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A has a book open that B has too');
  await sharedBook(run, A, 'book-a', 2);
  const w = reopen(run, A, 'book-a')!;
  await typesIn(-1)(run, w);
  await tick(run, B);
  await tick(run, A);
  const theirs = wordsIn(readText(fileOf(A, pages(w).at(-1)!))!).at(-1)!;
  typeAhead(w, last(w), `<p>${mintFor(run, 'A')()}</p>${w.pages.get(last(w))!}`);
  // on after the words that A's save takes out of the chapter
  if (on) await typesIn(-1)(run, w);
  await savePlace(w);
  assert.equal(run.events.windowTwins, 1, 'their version became a chapter');
  await then(w, theirs);
  await tick(run, B);
  await settle(run);
};
test(`${TWIN}, a known limit: the other device writes on in a chapter whose version was just kept as a chapter of its own`, limit, () => limited(TWIN, writesOnAfterTwin({})));
test('and when it writes on after that, not having heard of it', limit, () =>
  limited(TWIN, writesOnAfterTwin({ on: false, then: async (w) => { await typesIn(-2)(w.run, w); } })));
test('twin: it wrote no more', limit, () => clean(writesOnAfterTwin({ on: false }), null));
test(`${TWIN} covers their version alone: a word doubled in the chapter above fails, and one of theirs doubled when they wrote no more`, limit, async () => {
  for (const [on, which] of [[true, 'above'], [false, 'theirs']] as const) {
    let word = '';
    const out = await doubled(() => word, writesOnAfterTwin({ on, then: async (w, theirs) => {
      word = which === 'above' ? wordOf(w, 0) : theirs;
      await plants(w.run, pages(w)[0], word);
    } }));
    assert.deepEqual(out.limits, on ? [TWIN] : []);
  }
});
test(`${TWIN} is for two who type at once: a word doubled over a twin that a merge made fails, though the other device wrote on`, limit, async () => {
  let word = '';
  const out = await doubled(() => word, story({ theirs: typesIn(0), pulled: true, mine: async (w) => {
    word = wordsIn(readText(fileOf(w.d, pages(w)[0]))!).at(-1)!;
    await typesIn(0)(w.run, w);
    await merges(w);
    assert.equal(w.run.events.windowTwins, 1, 'their version became a chapter');
    await plants(w.run, pages(w)[0], word);
  } }));
  assert.deepEqual(out.limits, []);
});
test(`a word lost under ${TWIN} fails, though the limit covers it`, limit, async () => {
  let word = '';
  const out = await played(writesOnAfterTwin({ then: async (w, theirs) => {
    word = theirs;
    const { A, B } = w.run.world.devices;
    assert.ok(w.run.limits.marks.has(word), 'the limit covers it');
    for (const d of [A, B]) for (const p of pages(w)) {
      const text = readText(fileOf(d, p));
      if (text?.includes(word)) await d.sync.write([''], () => writeText(fileOf(d, p), text.replaceAll(word, '')));
    }
    detail(w.run, `${word} is taken out of every page by nobody`);
  } }), null);
  assert.ok(out.classes.includes('Lost-Words'), out.said);
  assert.match(out.said, new RegExp(`Lost-Words step \\d+: ${word},`));
});

/** Both have a chapter, made by a split, in which every word stands twice; both type in it, and A keeps B's version as a chapter of its own. */
const twinOfRepeated = (then: (w: Win, word: string) => Promise<unknown> = async () => {}): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A has a book open that B has too');
  await adds(run, A, (await sharedBook(run, A, 'book-a', 2)).at(-1)!);
  const p = chapterPath('book-a', await splits(reopen(run, A, 'book-a')!));
  await changeOn(run, A, p, (before) => ({ name: 'a copy of it all', after: `${before}${before}` }));
  await rest(run);
  const w = reopen(run, A, 'book-a')!;
  const word = wordsIn(w.pages.get(last(w))!)[0];
  await typesIn(-1)(run, w);
  await tick(run, B);
  await tick(run, A);
  typeAhead(w, last(w), `<p>${mintFor(run, 'A')()}</p>${w.pages.get(last(w))!}`);
  await savePlace(w);
  assert.equal(run.events.windowTwins, 1, 'their version became a chapter');
  assert.equal(pages(w).flatMap((at) => wordsIn(readText(fileOf(A, at))!)).filter((x) => x === word).length, 4, 'it stands twice in each');
  await then(w, word);
  await settle(run);
};
test('a word that stood twice in both versions stands four times once one is kept as a chapter, and five times fails', limit, async () => {
  await clean(twinOfRepeated(), null);
  let word = '';
  await doubled(() => word, twinOfRepeated(async (w, x) => { word = x; await plants(w.run, pages(w)[0], x); }));
});

/** A runs a chapter into the one above, where B's words are unseen: that save keeps B's version as a chapter of its own. A takes the merge back, or not. */
const undoesPastTwin = (undoes: boolean): Script => story({ theirs: typesIn(0), pulled: true, mine: async (w) => {
  await merges(w);
  assert.equal(w.run.events.windowTwins, 1, 'their version became a chapter');
  if (undoes) {
    assert.equal(w.undo.length, 0, 'the twin ended what there was to undo');
    assert.equal(await undo(w), null, 'the undo gives up');
  }
  await savePlace(w);
} });
// was Undo-Takes-Out-Their-Version: Lost-Words
test('an action whose save kept the other device\'s version as a chapter cannot be undone, and that chapter stays', limit, () => clean(undoesPastTwin(true), null));
test('twin: the action stands', limit, () => clean(undoesPastTwin(false), null));

/** A undoes a merge with B's note on A's disk, and a new chapter of B's too or none; then A does it again. */
const redoesOver = (chapter: boolean): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A has a book open that B has too');
  await sharedBook(run, A, 'book-a', 2);
  const w = reopen(run, A, 'book-a')!;
  await merges(w);
  await rest(run);
  const theirs = reopen(run, B, 'book-a')!;
  const word = mintFor(run, 'B')();
  await stick(theirs, last(theirs), word);
  detail(run, `A merges, and B sticks ${word}`);
  if (chapter) await addsAChapter(run);
  await tick(run, B);
  await tick(run, A);
  assert.equal(await undo(w), chapter ? null : 'merge', 'the chapter ends what there was to undo, and the note does not');
  assert.equal(await redo(w), chapter ? null : 'merge');
  assert.ok(JSON.stringify(w.sides.stickies.now).includes(word), 'the note is there');
  assert.equal(w.meta.chapterOrder.some((id) => id.startsWith('cB')), chapter, 'and so is the chapter');
  detail(run, 'A would undo the merge, and do it again');
  await settle(run);
};
// was Redo-Takes-Out-What-Came-In-During-The-Undo: Lost-Words
test('a note, or a note and a chapter, arrive before an undo and its redo, and neither takes them out', limit, async () => {
  for (const chapter of [true, false]) await clean(redoesOver(chapter), chapter ? 'undoesGivenUp' : 'windowUndoes');
});

/** The disk refuses a list beside the book for a while; the window closes before it is well again. */
const listRefusedAtClose = (name: SideName, refused: boolean): Script => async (run) => {
  const { A } = run.world.devices;
  run.steps.push('1. A has a book open');
  const [first] = await sharedBook(run, A, 'book-a', 2);
  await adds(run, A, first);
  await rest(run);
  const w = reopen(run, A, 'book-a')!;
  const lock = refused ? lockFile(fileOf(A, sidePath('book-a', name)), 'EBUSY') : null;
  if (name === 'darlings') await footnoteOut(w, chaptersIn(w)[0], cutAtEnd(w, chaptersIn(w)[0]));
  else await stick(w, last(w), mintFor(run, 'A')());
  await closes(w);
  if (lock) assert.ok(lock.stopped() > 1, 'the flush of the close was refused too');
  lock?.release();
  await settle(run);
};
// app/saving.js keepUnsavedWords keeps chapters in Unsaved/ as the window closes; a list still owed (app/cards.js writeSidecar) is kept in memory alone, so it goes with the app
for (const name of ['darlings', 'stickies'] as const) {
  test(`Refused-List-Lost-At-Close: ${name} that the disk refuses are in no file once the window is closed`, limit, () => fails(['Lost-Words'], listRefusedAtClose(name, true), null));
  test(`twin: the disk takes ${name}`, limit, () => clean(listRefusedAtClose(name, false), null));
}

/** A types in a chapter, syncs, and deletes it; its list goes up and the line goes before the file's delete does. B has a list of its own to send then, or not. */
const deletedAfterTyping = ({ typed, ownList }: { typed: boolean; ownList: boolean }): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A has a book open that B has too');
  const p = (await sharedBook(run, A, 'book-a', 2)).at(-1)!;
  if (typed) await adds(run, A, p);
  await tick(run, A);
  const w = reopen(run, A, 'book-a')!;
  await deletes(w);
  detail(run, `A deletes ${last(w)}`);
  assert.equal(await tickLosing(run, A, 'drop-before', 'remove', p, false), true, 'the list went up, and the delete did not');
  if (ownList) await addChapter(run, B, 'book-a');
  await tick(run, B);
  await settle(run);
};
// src/store/sync/engine.ts:406 takes the older edit for one made after the list let the chapter go: the cause of case 6, with a plain delete and no undo
test('Deleted-After-Typing-Comes-Back: a chapter typed in, synced and deleted is listed again by a device with a list of its own to send', limit, () =>
  fails(['Deleted-Chapter-Back'], deletedAfterTyping({ typed: true, ownList: true }), null));
test('twin: nothing was typed in it, or the other device had no list to send', limit, async () => {
  await clean(deletedAfterTyping({ typed: false, ownList: true }), null);
  await clean(deletedAfterTyping({ typed: true, ownList: false }), null);
});

/** A deletes a chapter B has written in unheard, with book.json held by another program or not; B's words come, and then the next flush saves the list. */
const deletedListRefused = (refused: boolean): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A has a book open that B has too');
  await sharedBook(run, A, 'book-a', 2);
  const w = reopen(run, A, 'book-a')!;
  await typesIn(-1)(run, w);
  const p = pages(w).at(-1)!;
  const lock = refused ? lockFile(fileOf(A, 'book-a/book.json'), 'EBUSY') : null;
  await deletes(w);
  lock?.release();
  assert.equal(readText(fileOf(A, p)) !== null, refused, 'whether the file stayed');
  await tick(run, B);
  await tick(run, A);
  await savePlace(w);
  await settle(run);
};
// app/vim.js deleteChapterQuiet throws when book.json is refused, so the file is never deleted: the next flush lets the chapter go by its list alone, and what has come into the file since is kept nowhere else
test('Refused-Delete-Hides-Their-Words: the list of a delete is refused once, and the other device\'s words in the chapter are in no list on either', limit, () =>
  fails(['Hidden-Words'], deletedListRefused(true), null));
test('twin: the disk took the list', limit, () => clean(deletedListRefused(false), null));

/** A adds a chapter and deletes it, and B's window looks once after each copy has heard of that; A takes the delete back, and B's window looks again and saves its place. */
const putsBackBlank = (blank: boolean): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A and B have a book open');
  await sharedBook(run, A, 'book-a', 2);
  await rest(run);
  const [w, theirs] = [reopen(run, A, 'book-a')!, reopen(run, B, 'book-a')!];
  const id = await addBlank(w, 1);
  if (!blank) await typeIn(w, id, `<p>${mintFor(run, 'A')()}</p>`);
  await rest(run);
  await deleteChapter(w, id);
  await rest(run);
  await look(theirs);
  assert.ok(!theirs.meta.chapterOrder.includes(id), 'B has heard of the delete');
  await undo(w);
  await rest(run);
  await look(theirs);
  assert.ok(w.meta.chapterOrder.includes(id) && readText(fileOf(B, chapterPath('book-a', id))) !== null, 'it is back in A, and B has its file');
  assert.equal(theirs.meta.chapterOrder.includes(id), !blank, 'whether B\'s window takes it in');
  await savePlace(theirs);
  detail(run, 'B\'s window looks and saves its place');
  await settle(run);
};
// app/saving.js lookAtDisk takes an empty chapter it once heard was deleted for an old list's, though its file is there, and the next save says so to every device
test('Put-Back-Blank-Chapter-Dropped: the delete of an empty chapter is taken back, and the other device takes the chapter out again', limit, () =>
  fails(['Unlisted-Chapter'], putsBackBlank(true), null));
test('twin: the chapter has a word in it', limit, () => clean(putsBackBlank(false), null));

/** Both run one chapter into the one above, B having looked at A's or not, and B takes its own back. */
const bothActOnOne = (looks: boolean): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A and B have a book open');
  await sharedBook(run, A, 'book-a', 3);
  await rest(run);
  const [w, theirs] = [reopen(run, A, 'book-a')!, reopen(run, B, 'book-a')!];
  const id = last(w);
  await merges(w);
  detail(run, `A runs ${id} into the chapter above`);
  if (looks) { await rest(run); await look(theirs); }
  assert.equal(theirs.meta.chapterOrder.includes(id), !looks, 'whether B still has the chapter');
  await merges(theirs);
  if (!looks) await tick(run, A);
  await undo(theirs);
  detail(run, 'B runs its last one into the chapter above, and takes that back');
  await settle(run);
};
// takeBack in app/undo.js writes the chapter again, whose words the other device has in the one above by now. No word is lost
test(`${BOTH}, a known limit: two devices run one chapter into the one above, not having heard of each other, and one of them takes that back`, limit, () =>
  limited(BOTH, bothActOnOne(false)));
/** Each has another chapter above the one it runs up: B has put a blank one there, and has not heard of A's merge, or A has done all of it alone. */
const runUpTwice = (second: 'B' | 'A', then: (w: Win, word: string) => Promise<unknown> = async () => {}): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A and B have a book open');
  await sharedBook(run, A, 'book-a', 3);
  await rest(run);
  const w = reopen(run, A, 'book-a')!;
  const [id, word] = [last(w), wordOf(w, -1)];
  const theirs = second === 'B' ? reopen(run, B, 'book-a')! : w;
  await merges(w);
  if (second === 'A') assert.equal(await undo(w), 'merge');
  await addBlank(theirs, theirs.meta.chapterOrder.indexOf(id));
  await merges(theirs);
  detail(run, `A runs ${id} into the chapter above, and ${second} runs it into a blank one`);
  await rest(run);
  await then(w, word);
  await settle(run);
};
test(`${BOTH}: and when both merges stand, into two chapters`, limit, () => limited(BOTH, runUpTwice('B')));
test('twin: one device alone does it twice: clean, and a word doubled there fails', limit, async () => {
  await clean(runUpTwice('A'), null);
  let word = '';
  const out = await doubled(() => word, runUpTwice('A', async (w, x) => { word = x; await plants(w.run, pages(w)[0], x); }));
  assert.deepEqual(out.limits, []);
});
test(`${BOTH} covers that chapter alone: a word of the one above doubled there fails`, limit, async () => {
  let word = '';
  const out = await doubled(() => word, runUpTwice('B', async (w) => { word = wordOf(w, 0); await plants(w.run, pages(w)[0], word); }));
  assert.deepEqual(out.limits, [BOTH]);
});
test('twin: it had heard', limit, () => clean(bothActOnOne(true), null));

/** A splits a chapter and sends it; B hears of the list, and of the new file or not; A takes the split back and sends that, and B, not having heard, types in the chapter if its window lets it. */
const typedBeforeItCame = (came: boolean): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A and B have a book open');
  for (const p of await sharedBook(run, A, 'book-a', 2)) await adds(run, A, p);
  await rest(run);
  const [w, theirs] = [reopen(run, A, 'book-a')!, reopen(run, B, 'book-a')!];
  const made = await splits(w);
  await tick(run, A);
  const p = chapterPath('book-a', made);
  if (!came) B.link.wall = { path: p, on: 'get', answer: () => ({ status: 503, body: '<h1>Not now</h1>' }) };
  await tick(run, B);
  await look(theirs);
  B.link.wall = null;
  assert.ok(theirs.meta.chapterOrder.includes(made), 'B shows the chapter');
  assert.equal(readText(fileOf(B, p)) !== null, came, 'whether B has its file');
  await undo(w);
  await tick(run, A);
  assert.equal(await refuses(theirs, `type in ${made}`, [made]), !came, 'B may type in it only once its file is here');
  if (came) await typeIn(theirs, made, `${theirs.pages.get(made)}<p>${mintFor(run, 'B')()}</p>`);
  detail(run, `A takes the split back${came ? `, and B types in ${made}` : ''}`);
  await settle(run);
};
// was Hidden-Words and Unlisted-Chapter: what was typed over the blank page went to a chapter A had taken out
test('Typed-Before-Its-File-Came: a split is taken back while the other device shows the new chapter, whose file it never got, and may not type in it', limit, () =>
  clean(typedBeforeItCame(false), null));
test('twin: the file had come, and what was typed is listed again', limit, () =>
  limited('Late-Write-In-An-Undone-Split-Doubles', typedBeforeItCame(true)));
