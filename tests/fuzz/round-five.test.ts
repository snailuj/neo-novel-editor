// The six faults the fifth review of PRs 41 and 42 found, each reached through the harness, and
// the known limit it names that no other device is needed for. The faults are in the product
// still: each is `fails([...])`, with the classes it gives, goes red once it is fixed, and then
// becomes `clean(`. The count after each script shows the state was reached. The twin under each
// is the same history without the fault's cause. An undo and the lists beside a book are written
// in lib/window.ts and lib/window-sides.ts after app/*.js: a fix made there has to be made in
// them too.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detail, fileOf, readText, writeText } from './lib/run.ts';
import { clean, fails, limited, played, type Script } from './lib/play.ts';
import { settle } from './lib/settle.ts';
import { stepTries, type TriesStep } from './lib/steps-tries.ts';
import { stepUndo, type UndoStep } from './lib/steps-undo.ts';
import { windowOn } from './lib/window.ts';
import { wordsIn } from './lib/oracle.ts';

const limit = { timeout: 180_000 };
const undoes = (o: UndoStep): Script => (run) => stepUndo(run, { d: run.world.devices.A, book: 'book-a', typed: false, sticky: false, looks: true, closes: true, ...o });
const tries = (o: TriesStep): Script => (run) => stepTries(run, { d: run.world.devices.A, book: 'book-a', further: false, typed: true, fresh: true, ticks: 1, ...o });

// app/undo.js:178: with nothing typed since, the undo takes what a look brought in for the action's own doing, and puts the old page over it
test('case 1, Undo-Reverts-The-Other-Device: words arrive in another chapter, and undoing a split, a delete or a merge takes them out', limit, async () => {
  for (const action of ['split', 'delete', 'merge'] as const) await fails(['Lost-Words'], undoes({ kind: 'undoOverWords', action }), 'undoesOverWords');
});
// app/undo.js:230: the note is in what the action is taken to have left, and not in what stood before it
test('case 1, the same for a sticky note that arrives', limit, () => fails(['Lost-Words'], undoes({ kind: 'undoOverWords', action: 'delete', sticky: true }), 'undoesOverWords'));
test('case 1, twin: something typed after the action, or nothing arrives', limit, async () => {
  for (const o of [{ typed: true }, { typed: true, sticky: true }, { meets: false }]) await clean(undoes({ kind: 'undoOverWords', action: 'delete', ...o }), 'undoesOverWords');
});

test('case 2, Undo-Takes-Away-The-Other-Device\'s-Chapter: a split is undone with the other device\'s words in the new chapter, looked at or not', limit, async () => {
  for (const looks of [true, false]) await fails(['Hidden-Words', 'Unlisted-Chapter'], undoes({ kind: 'undoOverChapter', looks }), 'undoesOverChapter');
});
test('case 2, twin: the other device wrote nothing in it', limit, () => clean(undoes({ kind: 'undoOverChapter', meets: false }), 'undoesOverChapter'));

// synced-store.ts:34: what the window last saw of the file is set before the write, so the next try reads the new entry as taken out elsewhere
for (const file of ['darlings', 'stickies', 'library'] as const) {
  test(`case 3, Failed-Sidecar-Save-Loses-The-New-Entry: ${file}, refused once at open or at rename and saved again`, limit, async () => {
    for (const [at, code] of [['open', 'ENOSPC'], ['rename', 'EPERM'], ['rename', 'EBUSY']] as const) {
      await fails(['Lost-Words'], tries({ kind: 'listRefused', file, at, code }), 'listsRefused');
    }
    await fails(['Lost-Words'], tries({ kind: 'listRefused', file, at: 'open', code: 'EPERM', further: true }), 'listsRefused');
  });
  test(`case 3, twin: ${file}, every save goes through`, limit, () => clean(tries({ kind: 'listRefused', file, fails: false }), 'listsRefused'));
}

const GIVEN_UP = [['delete', ['Deleted-Chapter-Back']], ['merge', ['Deleted-Chapter-Back', 'Doubled-Words']], ['restore', ['Hidden-Words', 'Unlisted-Chapter']]] as const;
for (const [then, classes] of GIVEN_UP) {
  test(`case 4, Give-Up-Forgets-What-Landed: a save lands unanswered, two more tries fail, and then a ${then}`, limit, async () => {
    for (const how of ['lost', 503, 413] as const) await fails([...classes], tries({ kind: 'saveGivenUp', then, how }), 'savesGivenUp');
  });
  test(`case 4, twin: one more try fails before the ${then}, and not two`, limit, () => clean(tries({ kind: 'saveGivenUp', then, tries: 2 }), 'savesGivenUp'));
}

for (const does of ['delete', 'merge'] as const) {
  test(`case 5, Delete-Of-A-Chapter-Not-Yet-Here: the first fetch of a new chapter fails, and it goes by a ${does} while it is shown empty`, limit, async () => {
    for (const ticks of [1, 4]) await fails(['Hidden-Words', 'Unlisted-Chapter'], tries({ kind: 'firstFetchFails', does, ticks }), 'firstFetchFails');
  });
  test(`case 5, twin: the fetch goes through before the ${does}`, limit, () => clean(tries({ kind: 'firstFetchFails', does, fails: false }), 'firstFetchFails'));
}
test('case 5, twin: the chapter shown empty is typed in, or left', limit, async () => {
  for (const does of ['type', 'leave'] as const) await clean(tries({ kind: 'firstFetchFails', does }), 'firstFetchFails');
});

test('case 6, Undone-Split-After-Typing: the new chapter is typed in and synced, and the split undone while the other device holds a list of its own', limit, () =>
  fails(['Doubled-Words', 'Undone-Chapter-Listed'], undoes({ kind: 'undoUnderTheirList' }), 'undoesUnderTheirList'));
test('case 6, twin: the other device holds nothing', limit, () => clean(undoes({ kind: 'undoUnderTheirList', meets: false }), 'undoesUnderTheirList'));

for (const action of ['delete', 'merge'] as const) {
  test(`a chapter that goes by a ${action} with the other device's words in it, pulled and not shown, has them kept aside`, limit, async () => {
    for (const meets of [true, false]) await clean(undoes({ kind: 'unseenGone', action, meets }), 'unseenGone');
  });
}

const BOTH = 'Undone-Merge-And-Split-Doubles';
const crossed = (o: UndoStep = {}): Script => undoes({ kind: 'undoDuringDelete', pulls: false, ...o });
test(`${BOTH}, a known limit: a merge is undone while its delete is on the way, and then the split`, limit, () => limited(BOTH, crossed()));
test(`${BOTH}, twin: the delete is answered before the merge is undone, or the device has pulled before the split is`, limit, async () => {
  for (const o of [{ meets: false }, { pulls: true }]) await clean(crossed(o), 'undoesDuringDelete');
});
test(`${BOTH} covers the words of that chapter alone: one of another chapter, doubled in the same history, fails`, limit, async () => {
  let word = '';
  const out = await played(async (run) => {
    await crossed()(run);
    const { A } = run.world.devices;
    const [first, second] = windowOn(run, A, 'book-a')!.meta.chapterOrder.map((id) => fileOf(A, `book-a/chapters/${id}.html`));
    word = wordsIn(readText(first)!)[0];
    await A.sync.write([''], () => writeText(first, `${readText(first)!}<p>${word}</p>`));
    detail(run, `${word} is planted once more in ${first}, and ${second} is left alone`);
    await settle(run);
  }, null);
  assert.deepEqual([out.classes, out.limits], [['Doubled-Words'], [BOTH]], out.said);
  assert.equal(out.said.match(/Doubled-Words step/g)!.length, 1);
  assert.match(out.said, new RegExp(`Doubled-Words step \\d+: ${word} `));
});
