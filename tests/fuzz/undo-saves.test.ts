// What an undo or a redo in the open window saves, and what it does when it cannot: a page, Darlings
// or book.json that the disk refuses, the other device's words that land in a file the undo is about
// to delete, and the app gone before a refused save was tried again. Beside each thing the ledger lets
// pass stands a word doubled, lost or hidden just outside it, planted as a fault would, which must
// still end red. The steps themselves are lib/steps-undo.ts, and the undo lib/window.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chapterPath } from './lib/books.ts';
import { lockFile } from './lib/device-disk.ts';
import type { ListTallies } from './lib/list-tallies.ts';
import { note, wordsIn } from './lib/oracle.ts';
import { clean, fails, played, type Script } from './lib/play.ts';
import { crash, detail, fileOf, readText, writeText, type Run } from './lib/run.ts';
import { rest, settle } from './lib/settle.ts';
import { tick } from './lib/steps-list.ts';
import { acts, justBefore, opened, splits, stepUndo, takesBack, types, writes, type Does, type UndoStep } from './lib/steps-undo.ts';
import { closes } from './lib/window-leave.ts';
import { sidePath, writeSide, type Entry } from './lib/window-sides.ts';
import { deleteToDarlings, footnoteOut, pageOf, reopen, savePlace, type Win } from './lib/window.ts';

const limit = { timeout: 180_000 };
const BOOK = 'book-a';
const lastOf = (w: Win) => w.meta.chapterOrder.at(-1)!;
const pathIn = (id: string) => chapterPath(BOOK, id);
const wordOf = (w: Win, id: string) => wordsIn(pageOf(w, id)).at(-1)!;
const bothRest = async (run: Run) => { assert.ok(await rest(run)); };

/** A's window on two chapters that B has too; `does`; then two settles. */
const inA = (does: (run: Run, w: Win) => Promise<unknown>): Script => async (run) => {
  run.steps.push('1. A has a book open that B has too');
  await does(run, await opened(run, run.world.devices.A, BOOK));
  await settle(run);
  await settle(run);
};
/** `work`, while A's disk refuses `p`; it must have come to that. */
async function refusing<T>(run: Run, p: string, work: () => Promise<T>): Promise<T> {
  const lock = lockFile(fileOf(run.world.devices.A, p), 'EBUSY');
  detail(run, `A's disk refuses ${p}`);
  try { return await work(); } finally { lock.release(); assert.ok(lock.stopped() > 0, `the disk refused ${p}`); }
}
/** A fault puts a word in once more: on a page, or in an entry of its own in Darlings. */
async function plants(run: Run, p: string, word: string): Promise<void> {
  const { A } = run.world.devices;
  const file = fileOf(A, p);
  await A.sync.write([''], () => {
    if (p.endsWith('.html')) { writeText(file, `${readText(file)!}<p>${word}</p>`); return; }
    writeText(file, JSON.stringify([...JSON.parse(readText(file) ?? '[]') as Entry[], { id: 'd-planted', html: `<p>${word}</p>` }]));
  });
  reopen(run, A, BOOK);
  detail(run, `${word} is planted in ${p}`);
}
/** The script ends red for this word, and for no other. */
async function red(name: string, script: (told: (word: string) => void) => Script, reached: keyof ListTallies | null = null): Promise<void> {
  let word = '';
  const out = await played(script((x) => { word = x; }), reached);
  assert.deepEqual([out.classes, out.limits], [[name], []], out.said);
  assert.deepEqual([...out.said.matchAll(new RegExp(`${name} step \\d+: (\\S+?),? `, 'g'))].map((m) => m[1]), [word], out.said);
}

const DARLINGS = sidePath(BOOK, 'darlings');
const LIST = `${BOOK}/book.json`;
const step = (o: UndoStep): Script => (run) => stepUndo(run, { d: run.world.devices.A, book: BOOK, typed: false, ...o });

// ---- a page the disk refuses ----

/** What the undo of each action has to write first: the chapter it puts back, or the one it makes whole. */
const pageRefused = (does: Does, which: 'above' | 'last', then: (run: Run, w: Win, words: string[]) => Promise<unknown>): Script => inA(async (run, w) => {
  const [above, id] = w.meta.chapterOrder.slice(-2);
  const order = w.meta.chapterOrder.join();
  const words = wordsIn(pageOf(w, id));
  await acts(w, does, id);
  await bothRest(run);
  assert.equal(await refusing(run, pathIn(which === 'above' ? above : id), () => takesBack(w)), true);
  assert.equal(w.meta.chapterOrder.join(), order, 'the book is on the page as it was');
  assert.deepEqual(wordsIn(pageOf(w, id)), words);
  await then(run, w, words);
});
const CASES = [['split', 'last'], ['merge', 'above'], ['merge', 'last'], ['delete', 'last'], ['darlings', 'last']] as const;
for (const [does, which] of CASES) {
  test(`a page is refused in the undo of a ${does}, the ${which === 'above' ? 'one above' : 'last one'}, and the next flush or the close saves it`, limit, async () => {
    for (const then of [savePlace, closes]) await clean(pageRefused(does, which, (_run, w) => then(w)), null);
  });
}
test('a word doubled in the book after a refused page fails: that Darlings hold the chapter still excuses no second copy of it on a page', limit, () =>
  red('Doubled-Words', (told) => pageRefused('darlings', 'last', async (run, w, words) => {
    assert.match(JSON.stringify(w.sides.darlings.now), new RegExp(words[0]), 'the refusal left the entry there');
    await savePlace(w);
    await bothRest(run);
    told(words[0]);
    await plants(run, pathIn(w.meta.chapterOrder[0]), words[0]);
  })));
const crashes = async (run: Run) => { crash(run, run.world.devices.A); };
test('a page is refused in the undo of a split, or of a chapter sent to Darlings, and the app is gone: each word is where it was', limit, async () => {
  for (const does of ['split', 'darlings'] as const) await clean(pageRefused(does, 'last', crashes), null);
});

// ---- book.json the disk refuses ----

const listRefused = (does: Does, then: (run: Run, w: Win, id: string) => Promise<unknown>, sent = true): Script => inA(async (run, w) => {
  await acts(w, does, lastOf(w));
  const id = lastOf(w);
  if (sent) await bothRest(run);
  assert.equal(await refusing(run, LIST, () => takesBack(w)), true);
  await then(run, w, id);
});
test('book.json is refused in an undo, and the next flush or the close saves it', limit, async () => {
  for (const does of ['split', 'merge', 'delete', 'darlings'] as const) for (const then of [savePlace, closes]) await clean(listRefused(does, (_run, w) => then(w)), null);
});
test('the look of an undo writes no book.json: one still owed goes down once, as the undo leaves the book', limit, () =>
  clean(inA(async (run, w) => {
    const order = w.meta.chapterOrder.join();
    await refusing(run, LIST, () => acts(w, 'delete', lastOf(w)));
    const { store } = w;
    const wrote: string[] = [];
    const writeBookMeta: typeof store.writeBookMeta = async (book, meta, ...rest) => { wrote.push((meta as unknown as { chapterOrder: string[] }).chapterOrder.join()); return store.writeBookMeta(book, meta, ...rest); };
    w.store = { ...store, writeBookMeta };
    assert.equal(await takesBack(w), true);
    w.store = store;
    assert.deepEqual(wrote, [order]);
  }), 'windowUndoes'));
test('a delete is taken back while it saves book.json: the chapter is in the book by the time its file would go, so the file stays', limit, () =>
  clean(inA(async (_run, w) => {
    const id = lastOf(w);
    const back = justBefore(w, 'writeBookMeta', () => takesBack(w));
    await acts(w, 'delete', id);
    back();
    assert.ok(w.meta.chapterOrder.includes(id), 'it was taken back');
    assert.ok(readText(fileOf(w.d, pathIn(id))) !== null, 'the file is there');
  }), 'windowUndoes'));
test('and the app is gone: the chapter an undo put back is listed again', limit, async () => {
  for (const does of ['merge', 'delete', 'darlings'] as const) await clean(listRefused(does, crashes), null);
});
test('the file of a chapter an undo took out may stay when book.json was refused, and a word of the other device\'s in it is still told of', limit, async () => {
  await clean(listRefused('split', async (run, w, made) => { await savePlace(w); assert.ok(readText(fileOf(w.d, pathIn(made))) !== null, 'the file is there'); }), null);
  await red('Hidden-Words', (told) => listRefused('split', async (run, w, made) => {
    const { A, B } = run.world.devices;
    run.windows.delete(`B/${BOOK}`);
    told(await writes(run, B, pathIn(made)));
    run.windows.delete(`B/${BOOK}`);
    await tick(run, B);
    await tick(run, A);
    await savePlace(w);
  }));
});
test('a file left by nobody\'s refusal is in no list, and fails', limit, async () => {
  const out = await played(inA(async (run, w) => {
    const made = await splits(w, lastOf(w));
    const text = pageOf(w, made);
    await bothRest(run);
    assert.equal(await takesBack(w), true);
    const { A } = run.world.devices;
    await A.sync.write([''], () => writeText(fileOf(A, pathIn(made)), text));
    detail(run, `the file of ${made} is planted`);
  }), 'windowUndoes');
  assert.ok(out.classes.includes('Unlisted-Chapter'), out.said);
});

// ---- Darlings the disk refuses ----

/** A split typed in since is undone, and the words that would go to Darlings cannot: the undo gives up. */
const darlingsRefused = (then: (run: Run, w: Win, at: { made: string; word: string }) => Promise<unknown>): Script => inA(async (run, w) => {
  const made = await splits(w, lastOf(w));
  const word = await types(w, made);
  await bothRest(run);
  assert.equal(await refusing(run, DARLINGS, () => takesBack(w)), false, 'the undo gave up');
  assert.ok(pageOf(w, made).includes(word) && w.meta.chapterOrder.includes(made), 'the book stays as it is');
  assert.ok(!JSON.stringify(w.sides.darlings.now).includes(word) && w.undo.length === 1, 'and the step can be tried again');
  await then(run, w, { made, word });
});
test('Darlings are refused in an undo, which gives up; then a flush, a close, a crash or another try', limit, async () => {
  for (const then of [(_: Run, w: Win) => savePlace(w), (_: Run, w: Win) => closes(w), crashes, (_: Run, w: Win) => takesBack(w)]) await clean(darlingsRefused(then), 'undoesDarlingsRefused');
});
test('a word that is in Darlings twice fails, though an undo that gave up had meant to put it there', limit, async () => {
  // A tries again, or B sends the chapter there: either way one entry is somebody's, and the other nobody's
  await red('Doubled-Words', (told) => darlingsRefused(async (run, w, { word }) => {
    await takesBack(w);
    await bothRest(run);
    told(word);
    await plants(run, DARLINGS, word);
  }), 'undoesDarlingsRefused');
  await red('Doubled-Words', (told) => darlingsRefused(async (run, _w, { made, word }) => {
    await deleteToDarlings(reopen(run, run.world.devices.B, BOOK)!, made);
    await bothRest(run);
    told(word);
    await plants(run, DARLINGS, word);
  }), 'undoesDarlingsRefused');
});

/** B sends the chapter to Darlings, and A's device has their list and not yet the book's: A's undo of the split sets the same word aside. */
const bothSetAside = (then: (run: Run, word: string) => Promise<unknown> = async () => {}): Script => inA(async (run, w) => {
  const { A, B } = run.world.devices;
  const made = await splits(w, lastOf(w));
  const word = await types(w, made);
  await bothRest(run);
  await deleteToDarlings(reopen(run, B, BOOK)!, made);
  await tick(run, B);
  A.link.wall = { path: LIST, on: 'get', answer: () => ({ status: 503, body: '<h1>Not now</h1>' }) };
  await tick(run, A);
  A.link.wall = null;
  assert.ok(readText(fileOf(A, DARLINGS))!.includes(word) && readText(fileOf(A, LIST))!.includes(made), 'A has their Darlings, and the old book.json');
  assert.equal(await takesBack(w), true);
  await bothRest(run);
  assert.equal(wordsIn(readText(fileOf(B, DARLINGS))!).filter((x) => x === word).length, 2, 'it is there twice');
  await then(run, word);
});
test('a word both devices put in Darlings stands there twice, and three times fails', limit, async () => {
  await clean(bothSetAside(), null);
  await red('Doubled-Words', (told) => bothSetAside(async (run, word) => { told(word); await plants(run, DARLINGS, word); }));
});

// ---- the other device's words, once the undo has looked ----

test('the other device\'s words land in the new chapter of a split after its undo looked, and go to Darlings before the file does', limit, () =>
  clean(step({ kind: 'undoOverLateWords' }), 'undoesOverLateWords'));
test('twin: it wrote nothing', limit, () => clean(step({ kind: 'undoOverLateWords', meets: false }), null));

/** The same by hand: B writes in the chapter A's split made, and A's device hears of it as A's undo saves its first page. */
const lateWords = (then: (run: Run, w: Win, at: { made: string; moved: string; theirs: string }) => Promise<unknown>, darlings = true): Script => inA(async (run, w) => {
  const { A, B } = run.world.devices;
  // Darlings have a file: a refused first write of one leaves a spare the store would read instead
  await acts(w, 'darlings', w.meta.chapterOrder[0]);
  const made = await splits(w, lastOf(w));
  const moved = wordOf(w, made);
  await bothRest(run);
  run.windows.delete(`B/${BOOK}`);
  const theirs = await writes(run, B, pathIn(made));
  run.windows.delete(`B/${BOOK}`);
  await tick(run, B);
  const back = justBefore(w, 'writeChapter', () => tick(run, A));
  const undoes = () => takesBack(w);
  assert.equal(await (darlings ? undoes() : refusing(run, DARLINGS, undoes)), true);
  back();
  await then(run, w, { made, moved, theirs });
});
test('a word of the chapter doubled in the book after that fails, and so does one of theirs doubled in Darlings', limit, async () => {
  await red('Doubled-Words', (told) => lateWords(async (run, w, { moved }) => {
    await settle(run);
    told(moved);
    await plants(run, pathIn(w.meta.chapterOrder[0]), moved);
  }), 'undoesOverLateWords');
  await red('Doubled-Words', (told) => lateWords(async (run, _w, { theirs }) => {
    await bothRest(run);
    told(theirs);
    await plants(run, DARLINGS, theirs);
  }), 'undoesOverLateWords');
});

// ---- the other device deletes for good what an undo here put back ----

/** Whether every word is on the chapter's page, or none is anywhere in the book, on both devices alike. */
function standsOnPage(run: Run, id: string, words: string[]): boolean {
  const on = run.world.all.map((d) => {
    const has = (p: string) => words.filter((x) => wordsIn(readText(fileOf(d, p)) ?? '').includes(x)).length;
    return [has(pathIn(id)), has(DARLINGS)];
  });
  const stands = on[0][0] > 0;
  for (const found of on) assert.deepEqual(found, [stands ? words.length : 0, 0], run.steps.join('\n'));
  return stands;
}
/** A sends a chapter to Darlings and takes that back, with what B does before it, in between or after; then all hear all, and the words are on the page or gone from the book. */
type Between = (run: Run, id: string) => Promise<unknown>;
const sendsAndTakesBack = (stands: boolean, { before, between, after }: { before?: Between; between?: Between; after?: Between }): Script => inA(async (run, w) => {
  const id = lastOf(w);
  const words = wordsIn(pageOf(w, id));
  assert.ok(words.length > 1);
  await before?.(run, id);
  await acts(w, 'darlings', id);
  await between?.(run, id);
  assert.equal(await takesBack(w), true);
  assert.deepEqual(wordsIn(pageOf(w, id)), words, 'the undo put the chapter back');
  await after?.(run, id);
  await settle(run);
  assert.equal(standsOnPage(run, id, words), stands, run.steps.join('\n'));
});
const deletesIt: Between = (run, id) => acts(reopen(run, run.world.devices.B, BOOK)!, 'delete', id);
/** B's writer clicks Delete forever on the one Darling there is (app/cards.js renderDarlings). */
const deletesTheDarling: Between = async (run) => {
  const w = reopen(run, run.world.devices.B, BOOK)!;
  const { darlings } = w.sides;
  assert.equal(darlings.now.length, 1);
  note(run.ledger, DARLINGS, JSON.stringify(darlings.now), '[]', 'B');
  darlings.now = [];
  assert.equal(await writeSide(w, 'darlings'), true);
  detail(run, 'B deletes the Darling for good');
};
test('twin: a chapter is sent to Darlings and that is undone, and B deletes nothing: it stands', limit, () => clean(sendsAndTakesBack(true, {}), 'windowUndoes'));
// Sent and taken back before anyone heard, the chapter is what it was, and B's writer deleted those words on purpose
test('a chapter B deleted for good, sent to Darlings and put back here before either heard of the other, stays deleted, whoever was first', limit, async () => {
  await clean(sendsAndTakesBack(false, { before: deletesIt }), 'windowUndoes');
  await clean(sendsAndTakesBack(false, { between: deletesIt }), 'windowUndoes');
  await clean(sendsAndTakesBack(false, { after: deletesIt }), 'windowUndoes');
});
test('and it stands when B\'s delete had reached the server before the undo put the chapter back', limit, () =>
  clean(sendsAndTakesBack(true, { between: async (run, id) => { await deletesIt(run, id); await tick(run, run.world.devices.B); } }), 'windowUndoes'));
test('B deletes for good the Darling, the only copy it knew of, while the undo put the chapter back: the chapter stands, whoever was first', limit, async () => {
  const hearsFirst: Between = async (run) => { await bothRest(run); };
  await clean(sendsAndTakesBack(true, { between: async (run, id) => { await hearsFirst(run, id); await deletesTheDarling(run, id); } }), 'windowUndoes');
  await clean(sendsAndTakesBack(true, { between: hearsFirst, after: deletesTheDarling }), 'windowUndoes');
});

// ---- redo ----

/** A chapter goes to Darlings, that is undone, and done again; the disk hears each. */
const redoes = (during: (w: Win) => void = () => {}, then: (run: Run, w: Win, words: string[]) => Promise<unknown> = async () => {}): Script => inA(async (run, w) => {
  const id = lastOf(w);
  const words = wordsIn(pageOf(w, id));
  await acts(w, 'darlings', id);
  await bothRest(run);
  assert.equal(await takesBack(w), true);
  assert.ok(!JSON.stringify(w.sides.darlings.now).includes(words[0]), 'the undo took it out of Darlings');
  await bothRest(run);
  during(w);
  assert.equal(await takesBack(w, true), true);
  assert.ok(!w.meta.chapterOrder.includes(id));
  await then(run, w, words);
});
test('a chapter sent to Darlings, undone and done again: its words are in Darlings, and one more undo has them on the page', limit, async () => {
  await clean(redoes(undefined, async (_run, w, words) => assert.deepEqual(wordsIn(JSON.stringify(w.sides.darlings.now)), words)), 'windowRedoes');
  await clean(redoes(undefined, async (_run, w, words) => { await takesBack(w); assert.deepEqual(wordsIn(pageOf(w, lastOf(w))), words); }), 'windowRedoes');
});
test('a word that is in Darlings twice after that fails', limit, () =>
  red('Doubled-Words', (told) => redoes(undefined, async (run, _w, words) => {
    await bothRest(run);
    told(words[0]);
    await plants(run, DARLINGS, words[0]);
  }), 'windowRedoes'));
test('a redo that drops what it had to put back in Darlings loses it, and is no delete of the writer\'s', limit, async () => {
  const words: string[] = [];
  const drops = (w: Win) => {
    // the entry is written, and is gone again before the redo goes on
    justBefore(w, 'writeJSON', async () => { words.push(...wordsIn(JSON.stringify(w.sides.darlings.now))); w.sides.darlings.now = []; });
  };
  const out = await played(redoes(drops, async (run, w) => { await savePlace(w); await run.world.devices.A.sync.write([''], () => writeText(fileOf(run.world.devices.A, DARLINGS), '[]')); }), 'windowRedoes');
  assert.ok(words.length > 0);
  assert.deepEqual(out.classes, ['Lost-Words'], out.said);
});

/** B deletes a footnote of the chapter, so a word of it is in Darlings, and A's device has that and not yet the page: A's redo puts the whole chapter beside it. */
const redoesBesideTheirs = (then: (run: Run, word: string) => Promise<unknown> = async () => {}): Script => inA(async (run, w) => {
  const { A, B } = run.world.devices;
  const id = lastOf(w);
  const page = pageOf(w, id);
  const at = page.lastIndexOf('<p>');
  const word = wordOf(w, id);
  await acts(w, 'darlings', id);
  await bothRest(run);
  assert.equal(await takesBack(w), true);
  await bothRest(run);
  await footnoteOut(reopen(run, B, BOOK)!, id, [page.slice(0, at), page.slice(at)]);
  await tick(run, B);
  A.link.wall = { path: pathIn(id), on: 'get', answer: () => ({ status: 503, body: '<h1>Not now</h1>' }) };
  await tick(run, A);
  A.link.wall = null;
  assert.equal(await takesBack(w, true), true);
  await bothRest(run);
  assert.equal(wordsIn(readText(fileOf(B, DARLINGS))!).filter((x) => x === word).length, 2, 'it is there twice');
  await then(run, word);
});
test('a word a redo puts in Darlings beside an entry of theirs that holds it stands there twice, and three times fails', limit, async () => {
  await clean(redoesBesideTheirs(), null);
  await red('Doubled-Words', (told) => redoesBesideTheirs(async (run, word) => { told(word); await plants(run, DARLINGS, word); }));
});

// ---- what is still wrong in the app ----
// Each of these goes red once it is fixed, and then becomes `clean(`. The twin has nothing refused.
const nothingRefused = (does: Does): Script => inA(async (run, w) => {
  await acts(w, does, lastOf(w));
  await bothRest(run);
  assert.equal(await takesBack(w), true);
  await crashes(run);
});
test('twin: an undo with nothing refused, and the app is gone', limit, async () => {
  for (const does of ['split', 'merge', 'delete', 'darlings'] as const) await clean(nothingRefused(does), 'windowUndoes');
});
// app/undo.js takeBack starts the saves of all chapters at once, so the one above loses the words on disk though the chapter they go back to was refused
test('Undone-Merge-Shortens-Before-It-Puts-Back: the chapter put back is refused, the one above is saved without its words, and the app is gone', limit, () =>
  fails(['Lost-Words'], pageRefused('merge', 'last', crashes), null));
// the text of a deleted chapter is in the window's undo alone, and after the undo on its page alone, until a save lands
test('Undone-Delete-Only-In-The-Window: the chapter put back is refused, and the app is gone before the next flush', limit, () =>
  fails(['Lost-Words'], pageRefused('delete', 'last', crashes), null));
// the chapters are written one by one, and nothing on disk says that an undo is half done
test('Half-Saved-Undo-Doubles: some of an undo is on disk and the rest was refused when the app is gone, so words stand in two chapters', limit, async () => {
  await fails(['Doubled-Words'], pageRefused('merge', 'above', crashes), null);
  await fails(['Doubled-Words'], listRefused('split', crashes), null);
});
// the file is back on disk under a book.json that names it as taken out, and no device takes that for a chapter put back
test('Undone-Delete-Stays-Out-Of-The-List: a delete is taken back before it was sent, book.json is refused, and the app is gone', limit, () =>
  fails(['Hidden-Words', 'Unlisted-Chapter'], listRefused('delete', crashes, false), null));
// app/undo.js takeBack goes on to the next file when Darlings refuse the words, with book.json saved without the chapter
test('Undone-Split-Hides-Their-Words: the other device\'s words come after the look, and Darlings are refused as the file is about to go', limit, () =>
  fails(['Hidden-Words'], lateWords(async (_run, w) => { await savePlace(w); }, false), null));
// app/saving.js flushAllSaves saves book.json though a chapter it lists was refused; the words are in Unsaved/ and in Darlings
test('Undone-Darlings-Lists-No-File: the chapter put back is refused until the window is closed', limit, () =>
  fails(['Missing-Chapter'], inA(async (run, w) => {
    const id = lastOf(w);
    await acts(w, 'darlings', id);
    await bothRest(run);
    await refusing(run, pathIn(id), async () => { await takesBack(w); await closes(w); });
  }), null));
