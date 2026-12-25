// A chapter whose list came before its file: the window shows it as not here yet and closes it for
// writing, until the file comes or pulls have found none for ten minutes. Each case names the line of
// the app it asks the model for. Below them: footnote words, which count as words, and the faults
// planted to show that the ledger sees a chapter kept closed for too long.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { LATEST } from './lib/actions.ts';
import { chapterPath } from './lib/books.ts';
import { lockFile } from './lib/device-disk.ts';
import { functionSource } from './lib/model-guard.ts';
import { clean, played, type Script } from './lib/play.ts';
import { detail, fileOf, mintFor, readText, writeText, type Run } from './lib/run.ts';
import { rest, settle } from './lib/settle.ts';
import { tick } from './lib/steps-list.ts';
import { acts, opened, splits, takesBack, types, writes } from './lib/steps-undo.ts';
import { stepWindow } from './lib/steps-window.ts';
import { deleteChapter, look, moveTo, onlyDrops, pageOf, reopen, savePlace, typeIn, wordsBeyond, type Win } from './lib/window.ts';
import { StoreError } from '../../src/store/types.ts';
import { runHistory } from './sync-history.ts';

const limit = { timeout: 180_000 };
const BOOK = 'book-a';
const last = (w: Win) => w.meta.chapterOrder.at(-1)!;
const PAGE = '<h1>Not now</h1>';

interface Late { w: Win; theirs: Win; made: string; word: string; p: string }
/** B splits a chapter and types in the new one; A's disk gets the list and not the file. A's window looks, or opens afresh. */
async function late(run: Run, how: 'look' | 'open'): Promise<Late> {
  const { A, B } = run.world.devices;
  run.steps.push('1. A and B have a book open');
  await opened(run, A, BOOK);
  const theirs = reopen(run, B, BOOK)!;
  let w = reopen(run, A, BOOK)!;
  const made = await splits(theirs, last(theirs));
  const word = await types(theirs, made);
  const p = chapterPath(BOOK, made);
  A.link.wall = { path: p, on: 'get', answer: () => ({ status: 503, body: PAGE }) };
  await tick(run, B);
  await tick(run, A);
  if (how === 'look') await look(w); else w = reopen(run, A, BOOK)!;
  assert.ok(w.meta.chapterOrder.includes(made), 'A lists it');
  assert.equal(readText(fileOf(A, p)), null, 'A has no file for it');
  return { w, theirs, made, word, p };
}
/** What A and B do, then two settles. */
const inA = (does: (run: Run) => Promise<unknown>): Script => async (run) => { await does(run); await settle(run); await settle(run); };
const run1 = (name: string, does: (run: Run) => Promise<unknown>) => test(name, limit, () => clean(inA(does), null));

// ---- the chapter arrives, or never does ----
for (const how of ['look', 'open'] as const) {
  run1(`late by ${how}: nobody writes in it; once its file is here the next look shows the words and it is open for writing (app/saving.js:1461)`, async (run) => {
    const { w, made, word } = await late(run, how);
    await look(w);
    assert.ok(w.unloaded.has(made), 'Not here yet');
    run.world.devices.A.link.wall = null;
    await tick(run, run.world.devices.A);
    await look(w);
    assert.ok(!w.unloaded.has(made), 'it opened');
    assert.ok(pageOf(w, made).includes(word), 'with its words');
    await types(w, made);
  });
  run1(`late by ${how}: a save, a close or an undo beside it writes nothing over it (app/saving.js:300,330)`, async (run) => {
    const { w, p, made } = await late(run, how);
    const { A } = run.world.devices;
    await savePlace(w);
    assert.equal(readText(fileOf(A, p)), null, 'no blank page written');
    await acts(w, 'delete', w.meta.chapterOrder[0]);
    await takesBack(w);
    await savePlace(w);
    assert.equal(readText(fileOf(A, p)), null, 'no blank page written');
    assert.ok(w.unloaded.has(made));
    A.link.wall = null;
  });
}
/** B's list names a chapter that has no file on any device or on the server; A's window has looked, and so has B's. */
async function ghost(run: Run): Promise<{ w: Win; theirs: Win; id: string }> {
  const { A, B } = run.world.devices;
  run.steps.push('1. A has a book open');
  await opened(run, A, BOOK);
  const [file, id] = [fileOf(B, `${BOOK}/book.json`), 'cGhost'];
  await B.sync.write([''], () => { const book = JSON.parse(readText(file)!) as { chapterOrder: string[] }; book.chapterOrder.push(id); writeText(file, JSON.stringify(book)); });
  await tick(run, B);
  await tick(run, A);
  const [w, theirs] = [reopen(run, A, BOOK)!, reopen(run, B, BOOK)!];
  await look(w);
  await look(theirs);
  return { w, theirs, id };
}
run1('no file ever comes: blank after ten minutes of pulls, and open for writing (engine.ts noteMissing); at once on the device that listed it', async (run) => {
  const { A } = run.world.devices;
  const { w, theirs, id } = await ghost(run);
  assert.ok(w.unloaded.has(id), 'A: Not here yet');
  assert.ok(!theirs.unloaded.has(id), 'B: blank');
  for (const [minutes, closed] of [[5, true], [6, false]] as const) {
    run.world.passTime(minutes * 60_000);
    await tick(run, A);
    await look(w);
    assert.equal(w.unloaded.has(id), closed, `after ${minutes} minutes more`);
  }
  await types(w, id);
});

for (const how of ['look', 'open'] as const) {
  run1(`late by ${how}; the file is on the disk and the window has not looked; a flush leaves it alone, told by the ledger alone (app/saving.js:330)`, async (run) => {
    const { w, made } = await late(run, how);
    const { A } = run.world.devices;
    await acts(w, 'delete', w.meta.chapterOrder[0]); // the store has heard what the window opened on
    detail(run, `the window holds ${JSON.stringify(w.disk.get(made))} as what it knows the file to be (app: nothing, app/saving.js:1388)`);
    A.link.wall = null;
    await tick(run, A);
    await savePlace(w);
    await tick(run, A);
  });
}

// was Hidden-Words, in seeds 700423 and 700474
run1('a chapter shown before its file is typed in and then deleted, where the window lets that happen', async (run) => {
  const { w, made } = await late(run, 'look');
  if (!w.unloaded.has(made)) { await types(w, made); await deleteChapter(w, made); }
  run.world.devices.A.link.wall = null;
});

// ---- what the app refuses on it ----
const same = (w: Win, order: string, made: string) => {
  assert.equal(w.meta.chapterOrder.join(), order, 'the book is as it was');
  assert.ok(w.unloaded.has(made), 'still not loaded');
};
const DOES = ['delete', 'darlings', 'merge'] as const;
for (const how of ['look', 'open'] as const) for (const does of DOES) {
  run1(`late by ${how}: ${does} is refused (${{ delete: 'app/vim.js:399', darlings: 'app/editor.js:274', merge: 'app/editor.js:196, no caret' }[does]})`, async (run) => {
    const { w, made } = await late(run, how);
    const order = w.meta.chapterOrder.join();
    await acts(w, does, made);
    same(w, order, made);
    run.world.devices.A.link.wall = null;
  });
}
/** The other routes: a free stretch and stepWindow act with no `acts`, and draw from what the window counts as loaded. */
run1('late by open, the first thing the window does is to type in it: steps-free.ts:22 typable() may not offer it (app/editor.js:196)', async (run) => {
  const { w, made } = await late(run, 'open');
  run.world.devices.A.link.wall = null;
  assert.ok(!w.meta.chapterOrder.filter((id) => !w.unloaded.has(id)).includes(made), 'typable() offers a late chapter to type in');
});
/** The chapter below a late one is the only one with a chapter above it and a file: stepWindow's merge draws it or nothing. */
for (const how of ['look', 'open'] as const) run1(`late by ${how}: stepWindow's merge runs nothing into it (steps-window.ts:19, app/typing.js:630)`, async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A and B have a book open');
  await opened(run, B, BOOK);
  for (let n = 0; n < 2; n += 1) await writes(run, B, chapterPath(BOOK, reopen(run, B, BOOK)!.meta.chapterOrder[0]));
  await rest(run);
  const theirs = reopen(run, B, BOOK)!;
  const w0 = reopen(run, A, BOOK)!;
  while (theirs.meta.chapterOrder.length > 2) await deleteChapter(theirs, last(theirs));
  const made = await splits(theirs, theirs.meta.chapterOrder[0]);
  A.link.wall = { path: chapterPath(BOOK, made), on: 'get', answer: () => ({ status: 503, body: PAGE }) };
  await tick(run, B); await tick(run, A);
  const w = how === 'open' ? reopen(run, A, BOOK)! : w0;
  if (how === 'look') await look(w);
  const order = w.meta.chapterOrder.join();
  assert.equal(w.meta.chapterOrder.indexOf(made), 1, order);
  // with nothing to draw the step has no chapter to act on, which is right
  await stepWindow(run, { d: A, book: BOOK, how: 'merge' }).catch((err: Error) => { if (err.message.startsWith('harness:')) throw err; });
  assert.equal(w.meta.chapterOrder.join(), order, 'nothing ran into it');
  A.link.wall = null;
});
run1('late by open; the file comes before the window looks; a delete is still refused (app/core.js:79, app/vim.js:399)', async (run) => {
  const { w, made, p } = await late(run, 'open');
  const { A } = run.world.devices;
  A.link.wall = null;
  await tick(run, A);
  assert.ok(readText(fileOf(A, p)) !== null, 'the file is here');
  const order = w.meta.chapterOrder.join();
  await acts(w, 'delete', made);
  assert.equal(w.meta.chapterOrder.join(), order, 'the app still shows Not here yet, and refuses');
});
run1('a late chapter can be moved, and another chapter deleted and put back (app/cards.js:1248 refuses nothing)', async (run) => {
  const { w, made } = await late(run, 'look');
  await moveTo(w, made, 0);
  assert.equal(w.meta.chapterOrder[0], made);
  run.world.devices.A.link.wall = null;
});

// ---- a footnote, kept on its marker (app/footnotes.js:footnoteMark) ----
const FN = (word: string) => `<span class="fn" contenteditable="false" data-note="${word}">\u200b</span>`;
run1('a footnote made here, not shown there; the other device types in the chapter: the note is not dropped (app/saving.js wordsBeyond)', async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A and B have a book open');
  const a = await opened(run, A, BOOK);
  const b = reopen(run, B, BOOK)!;
  const id = last(a);
  const note = mintFor(run, 'A')();
  await typeIn(a, id, pageOf(a, id).replace(/<\/p>$/, `${FN(note)}</p>`));
  detail(run, `A makes the footnote ${note}`);
  await tick(run, A); await tick(run, B);
  await types(b, id); // B's window has not looked
  assert.equal(run.events.windowTwins, 1, 'B keeps the version with the note as a chapter of its own');
});

run1('a footnote both devices show is worded anew here; the other device types in the chapter before it looks: the new words are not dropped', async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A and B have a book open');
  const a = await opened(run, A, BOOK);
  const id = last(a);
  const [first, second] = [mintFor(run, 'A')(), mintFor(run, 'A')()];
  await typeIn(a, id, pageOf(a, id).replace(/<\/p>$/, `${FN(first)}</p>`));
  await tick(run, A); await tick(run, B);
  const b = reopen(run, B, BOOK)!;
  assert.ok(pageOf(b, id).includes(first), 'B shows the note');
  await typeIn(a, id, pageOf(a, id).replace(FN(first), FN(second)));
  detail(run, `A words the footnote ${first} anew: ${second}`);
  await tick(run, A); await tick(run, B);
  assert.ok(readText(fileOf(B, chapterPath(BOOK, id)))!.includes(second), 'B has the new words on its disk');
  await types(b, id); // B's window has not looked
  assert.equal(run.events.windowTwins, 1, 'B keeps the version with the new words as a chapter of its own');
});

/** The app's own function, run as it is. */
function fromApp(name: 'wordsBeyond' | 'onlyDrops'): (a: string, b: string) => boolean {
  const source = functionSource(fs.readFileSync(path.join(import.meta.dirname, '../../app/saving.js'), 'utf8'), name)!;
  return new Function(`${source}\nreturn ${name};`)() as (a: string, b: string) => boolean;
}
test('the model tells more words and fewer words as the app does, a footnote\'s among them only where the app counts those', () => {
  const [plain, noted, other] = ['<p>wA1b wA2c</p>', `<p>wA1b wA2c${FN('wA3d')}</p>`, `<p>wA1b wA2c${FN('wB4f &lt;i&gt;')}</p>`];
  // the two texts; whether the first holds more words; whether the second is an older copy of the first
  const cases: [string, string, boolean, boolean][] = [
    [plain, plain, false, false], [plain, '<p>wA1b</p>', true, true], ['<p>wA1b</p>', plain, false, false],
    [plain, '<p>wA1b wA3d</p>', true, false], ['<p>wA1b wA1b</p>', '<p>wA1b</p>', true, true],
    [noted, plain, true, true], [plain, noted, false, false], [noted, other, true, false], [other, noted, true, false],
    // a word in any other tag is no word, and neither device made it here: the word The is one
    ['<p data-x="wA9k">wA1b</p>', '<p>wA1b</p>', false, false], ['<p>The wA1b</p>', '<p>wA1b</p>', true, true],
    ['<p>wA1b&nbsp;wA2c</p>', plain, false, false],
  ];
  for (const [a, b, beyond, drops] of cases) {
    assert.deepEqual([wordsBeyond(a, b), onlyDrops(a, b)], [beyond, drops], `the model: ${a} and ${b}`);
    assert.deepEqual([fromApp('wordsBeyond')(a, b), fromApp('onlyDrops')(a, b)], [beyond, drops], `the app: ${a} and ${b}`);
  }
});

// ---- what the ledger says of a chapter kept closed ----

/** From here on the window's store says of the chapter that it is still to come. */
const saysLate = (w: Win, id: string): void => {
  const { store } = w;
  w.store = { ...store, readChapter: async (book, one) => { if (one === id) throw new StoreError('not_here', 'planted'); return store.readChapter(book, one); } };
};
const classesOf = async (does: (run: Run) => Promise<unknown>) => (await played(inA(does), null)).classes;
test('Stuck-Not-Here: a chapter whose file has come stays closed; twin: it opens', limit, async () => {
  const arrives = (planted: boolean) => async (run: Run) => {
    const { w, made } = await late(run, 'look');
    run.world.devices.A.link.wall = null;
    if (planted) saysLate(w, made);
  };
  assert.deepEqual(await classesOf(arrives(true)), ['Stuck-Not-Here']);
  assert.deepEqual(await classesOf(arrives(false)), []);
});
test('Stuck-Not-Here: a chapter with no file to come stays closed after ten minutes of pulls; twin: it opens blank, and only its file is missing', limit, async () => {
  const never = (planted: boolean) => async (run: Run) => { const { w, id } = await ghost(run); if (planted) saysLate(w, id); };
  assert.deepEqual(await classesOf(never(true)), ['Missing-Chapter', 'Stuck-Not-Here']);
  assert.deepEqual(await classesOf(never(false)), ['Missing-Chapter']);
});

/** B takes back the split whose new chapter is late in A's window. B's disk refuses the list once, so the file stays, and comes to A with a list that no longer names it. A fault may put it back in the window's list. */
const outOfTheList = (named: boolean) => async (run: Run) => {
  const { A, B } = run.world.devices;
  const { w, theirs, made, p } = await late(run, 'look');
  const lock = lockFile(fileOf(B, `${BOOK}/book.json`), 'EBUSY');
  await takesBack(theirs);
  lock.release();
  await savePlace(theirs);
  assert.ok(lock.stopped() > 0 && readText(fileOf(B, p)) !== null, 'the file stayed');
  A.link.wall = null;
  await rest(run);
  await look(w);
  assert.ok(readText(fileOf(A, p)) !== null && !w.meta.chapterOrder.includes(made), 'A has its file, and no list names it');
  assert.ok(w.unloaded.has(made) && w.late.has(made), 'the window still has it down as late');
  if (named) { w.meta.chapterOrder.push(made); saysLate(w, made); }
};
test('Stuck-Not-Here is for the chapters the window lists: one out of its list is shown nowhere; twin: in the list it is told of', limit, async () => {
  assert.deepEqual(await classesOf(outOfTheList(false)), []);
  assert.ok((await classesOf(outOfTheList(true))).includes('Stuck-Not-Here'));
});

// was Hidden-Words: a chapter shown blank before its file came was typed in or taken out
// 700094 no longer goes that way when the store calls such a chapter blank: its window opens without the file, and is closed before the store is asked
// played as before the latest kinds of step came, by which each was found
for (const seed of [700094, 700423, 700474]) {
  test(`seed ${seed} ends clean`, limit, async () => { const { violations } = await runHistory(seed, { without: LATEST }); assert.deepEqual(violations, []); });
}
