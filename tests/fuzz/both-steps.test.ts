// The steps that came with round 8: a footnote that the other device's typing meets, a chapter whose
// file does not come for ten minutes, and an entry deleted from Darlings while the other device puts
// one in. Each reaches the state it is there for and ends clean, by the ledger alone.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LATEST } from './lib/actions.ts';
import { chapterPath } from './lib/books.ts';
import { failOnce, lockFile } from './lib/device-disk.ts';
import { footnoteMark, markersIn, missesNotes, noted, noteWords } from './lib/footnotes.ts';
import { wordsIn } from './lib/oracle.ts';
import { clean, played, type Script } from './lib/play.ts';
import { fileOf, readText, writeText, type Run } from './lib/run.ts';
import { rng } from './lib/rng.ts';
import { rest, settle } from './lib/settle.ts';
import { stepFootnote, stepThrow } from './lib/steps-both.ts';
import { stepLate } from './lib/steps-late.ts';
import { addDarling } from './lib/steps-tries.ts';
import { acts, opened, takesBack } from './lib/steps-undo.ts';
import { keyOfEntry, sidePath } from './lib/window-sides.ts';
import { closeWindow, savePlace, throwAway, type Win } from './lib/window.ts';
import { runHistory } from './sync-history.ts';

const limit = { timeout: 180_000 };
const BOOK = 'book-a';

// ---- a footnote ----

test('a footnote is made of a new word of a paragraph, new or in one that is there, and no word goes or comes twice', () => {
  const before = `<h2>wA1b</h2><p>wA2c${footnoteMark('wA3d')}</p><p>***</p>`;
  const after = `<h2>wA1b wA4f</h2><p>wA2c${footnoteMark('wA3d')} wA5g</p><p>*** wA6h</p><p>wA7j</p>`;
  const made = Array.from({ length: 600 }, (_, seed) => noted(rng(seed), before, after)).filter((m) => m !== null);
  assert.ok(made.length > 50 && made.length < 150, `${made.length} of 600`);
  for (const { html, word, how } of made) {
    assert.deepEqual(wordsIn(html).sort(), wordsIn(after).sort(), html);
    assert.ok(['wA5g', 'wA7j'].includes(word), `${word} was no new word of a paragraph`);
    assert.ok(noteWords(html).includes(word), html);
    assert.equal(markersIn(html), how === 'new' ? 2 : 1, html);
    assert.ok(!html.includes('<p></p>'), html);
  }
  assert.deepEqual([...new Set(made.map(({ how, word }) => `${how} ${word}`))].sort(), ['new wA5g', 'new wA7j', 'worded anew wA5g', 'worded anew wA7j']);
  assert.ok(Array.from({ length: 600 }, (_, seed) => noted(rng(seed), before, before)).every((m) => m === null), 'with nothing new there is none');
});

test('what a page misses of the footnotes on the disk', () => {
  const [plain, one, more] = ['<p>wA1b</p>', `<p>wA1b${footnoteMark('wA2c')}</p>`, `<p>wA1b${footnoteMark('wA2c wA3d')}</p>`];
  assert.deepEqual([missesNotes(plain, one), missesNotes(one, more), missesNotes(one, one), missesNotes(one, plain), missesNotes(plain, '<p>wA1b wA2c</p>')], ['new', 'worded anew', null, null, null]);
});

for (const ahead of [false, true]) {
  const when = ahead ? 'and has not saved when it looks' : 'and saves before it looks';
  test(`a new footnote meets what the other device types, ${when}`, limit, () => clean((run) => stepFootnote(run, { how: 'new', ahead }), 'footnotesMet'));
  test(`a footnote worded anew meets what the other device types, ${when}`, limit, () => clean((run) => stepFootnote(run, { how: 'worded anew', ahead }), 'footnotesMetWordedAnew'));
}

// ---- a file that does not come ----

test('a chapter whose file does not come for ten minutes is blank and open; the file comes after that', limit, () =>
  clean((run) => stepLate(run, { then: 'comes', typed: false }), 'filesCameLate'));
test('the same, with words typed in the blank chapter before the file comes', limit, () =>
  clean((run) => stepLate(run, { then: 'comes', typed: true }), 'filesNeverCame'));
test('a chapter whose file is lost for good is blank and open after ten minutes', limit, () =>
  clean(async (run) => { await stepLate(run, { then: 'lost' }); assert.equal(run.events.filesLost, 1); }, 'filesNeverCame'));

// ---- an entry deleted from Darlings ----

for (const first of ['delete', 'add'] as const) {
  test(`an entry is deleted on one device while the other puts one in, the ${first} sent first`, limit, () => clean((run) => stepThrow(run, { first }), 'throwsMeetAdds'));
}

/** A deletes the one entry of Darlings, and then this. */
const thrown = (then: (run: Run, w: Win, words: string[]) => Promise<unknown>): Script => async (run) => {
  const { A } = run.world.devices;
  run.steps.push('1. A has a book open that B has too');
  const w = await opened(run, A, BOOK);
  await addDarling(w);
  await rest(run);
  const [entry] = w.sides.darlings.now;
  await throwAway(w, keyOfEntry(entry));
  await then(run, w, wordsIn(JSON.stringify(entry)));
  await settle(run);
};
const inDarlings = (run: Run): string[] => wordsIn(readText(fileOf(run.world.devices.B, sidePath(BOOK, 'darlings'))) ?? '');
/** A fault takes everything out of A's list, past its window. */
const emptied = async (run: Run) => { await rest(run); await run.world.devices.A.sync.write([''], () => writeText(fileOf(run.world.devices.A, sidePath(BOOK, 'darlings')), '[]')); };
const classesOf = async (script: Script) => (await played(script, null)).classes;

test('words deleted from Darlings are owed no more; an undo owes them again, and a redo does not', limit, async () => {
  await clean(thrown(async (run, _w, words) => { await rest(run); assert.ok(words.length); assert.deepEqual(inDarlings(run), []); }), 'darlingsThrownAway');
  const undone = thrown(async (run, w, words) => { assert.equal(await takesBack(w), true); await rest(run); assert.deepEqual(inDarlings(run), words); });
  await clean(undone, 'windowUndoes');
  assert.deepEqual(await classesOf(thrown(async (run, w) => { await takesBack(w); await emptied(run); })), ['Lost-Words'], 'owed again');
  await clean(thrown(async (run, w) => { await takesBack(w); await takesBack(w, true); await rest(run); assert.deepEqual(inDarlings(run), []); }), 'windowRedoes');
});

/** An undo whose page the disk refused leaves a chapter on its page and its entry in Darlings; the entry is deleted forever, and then this. */
const besideItsPage = (then: (run: Run, w: Win, id: string) => Promise<unknown>): Script => async (run) => {
  const { A } = run.world.devices;
  run.steps.push('1. A has a book open that B has too');
  const w = await opened(run, A, BOOK);
  const id = w.meta.chapterOrder.at(-1)!;
  await acts(w, 'darlings', id);
  const lock = lockFile(fileOf(A, chapterPath(BOOK, id)), 'EBUSY');
  try { assert.equal(await takesBack(w), true); } finally { lock.release(); }
  await savePlace(w);
  assert.equal(w.sides.darlings.now.length, 1, 'the entry stays');
  await throwAway(w, keyOfEntry(w.sides.darlings.now[0]));
  await settle(run);
  await then(run, w, id);
  await settle(run);
};
test('words deleted from Darlings that stand on a page too are owed there still, until they go from that as well', limit, async () => {
  await clean(besideItsPage(async () => {}), 'darlingsThrownAway');
  await clean(besideItsPage((_run, w, id) => acts(w, 'delete', id)), 'darlingsThrownAway');
  assert.deepEqual(await classesOf(besideItsPage(async (run, _w, id) => {
    const { A, B } = run.world.devices;
    // no window keeps what it shows aside
    for (const d of [A, B]) closeWindow(run, d, BOOK);
    await A.sync.write([''], () => writeText(fileOf(A, chapterPath(BOOK, id)), '<p><br></p>'));
  })), ['Lost-Words']);
});

test('a delete the disk refuses once is tried again by the next flush', limit, () => clean(async (run) => {
  const { A } = run.world.devices;
  run.steps.push('1. A has a book open that B has too');
  const w = await opened(run, A, BOOK);
  await addDarling(w);
  await rest(run);
  const fault = failOnce(fileOf(A, sidePath(BOOK, 'darlings')), 'rename', 'EBUSY');
  try { assert.equal(await throwAway(w, keyOfEntry(w.sides.darlings.now[0])), false); } finally { fault.release(); }
  assert.ok(w.sides.darlings.pending);
  await savePlace(w);
  await rest(run);
  assert.deepEqual(inDarlings(run), []);
  await settle(run);
}, 'darlingsThrownAway'));

// ---- in seeded histories ----

test('seeded histories put words in footnotes and delete from Darlings inside other steps; with the latest kinds off they do neither', limit, async () => {
  const sums = async (without: readonly string[]) => {
    const all = [];
    for (const seed of [1, 2, 3, 4, 5, 6]) all.push((await runHistory(seed, { without })).events);
    return all.reduce((n, e) => ({ notes: n.notes + e.footnotesTyped, thrown: n.thrown + e.darlingsThrownAway }), { notes: 0, thrown: 0 });
  };
  const on = await sums([]);
  assert.ok(on.notes > 0 && on.thrown > 0, JSON.stringify(on));
  assert.deepEqual(await sums(LATEST), { notes: 0, thrown: 0 });
});
