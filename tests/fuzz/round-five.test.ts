// The six faults the fifth review of PRs 41 and 42 found, each reached through the harness. All six
// are fixed: each script has to end clean, with the classes it gave before over it, and the count
// after it shows the state was reached. The twin under each is the same history without the fault's
// cause. An undo and the lists beside a book are written in lib/window.ts and lib/window-sides.ts
// after app/*.js: a change made there has to be made in them too.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chapterPath, parseBook } from './lib/books.ts';
import { clean, type Script } from './lib/play.ts';
import { fileOf, readText } from './lib/run.ts';
import { stepTries, type TriesStep } from './lib/steps-tries.ts';
import { stepUndo, type UndoStep } from './lib/steps-undo.ts';

const limit = { timeout: 180_000 };
const undoes = (o: UndoStep): Script => (run) => stepUndo(run, { d: run.world.devices.A, book: 'book-a', typed: false, sticky: false, looks: true, closes: true, ...o });
const tries = (o: TriesStep): Script => (run) => stepTries(run, { d: run.world.devices.A, book: 'book-a', further: false, typed: true, fresh: true, ticks: 1, ...o });

// was Lost-Words, when an undo went ahead over them. Now it gives up, by the look before it or its own
test('case 1, Undo-Reverts-The-Other-Device: words arrive in another chapter, and a split, a delete or a merge is not undone over them', limit, async () => {
  for (const action of ['split', 'delete', 'merge'] as const) {
    await clean(undoes({ kind: 'undoOverWords', action }), 'undoesOverWords');
    await clean(undoes({ kind: 'undoOverWords', action, looks: false }), 'undoesGivenUp');
  }
});
// was Lost-Words
test('case 1, the same for a sticky note that arrives, over which the undo goes ahead', limit, async () => {
  for (const reached of ['undoesOverWords', 'windowUndoes'] as const) await clean(undoes({ kind: 'undoOverWords', action: 'delete', sticky: true }), reached);
});
test('case 1, twin: something typed after the action, or nothing arrives', limit, async () => {
  for (const o of [{ typed: true }, { typed: true, sticky: true }, { meets: false }]) await clean(undoes({ kind: 'undoOverWords', action: 'delete', ...o }), 'undoesOverWords');
});

// was Hidden-Words and Unlisted-Chapter. Now the undo gives up, and the chapter stays with the words
test('case 2, Undo-Takes-Away-The-Other-Device\'s-Chapter: a split is not undone with the other device\'s words in the new chapter, looked at or not', limit, async () => {
  for (const looks of [true, false]) await clean(undoes({ kind: 'undoOverChapter', looks }), 'undoesOverChapter');
  await clean(undoes({ kind: 'undoOverChapter', looks: false }), 'undoesGivenUp');
});
test('case 2, twin: the other device wrote nothing in it', limit, () => clean(undoes({ kind: 'undoOverChapter', meets: false }), 'windowUndoes'));

// was Lost-Words. src/store/synced-store.ts:35 moves what the window last saw of the file only once the write is down
for (const file of ['darlings', 'stickies', 'library'] as const) {
  test(`case 3, Failed-Sidecar-Save-Loses-The-New-Entry: ${file}, refused once at open or at rename and saved again`, limit, async () => {
    for (const [at, code] of [['open', 'ENOSPC'], ['rename', 'EPERM'], ['rename', 'EBUSY']] as const) {
      await clean(tries({ kind: 'listRefused', file, at, code }), 'listsRefused');
    }
    await clean(tries({ kind: 'listRefused', file, at: 'open', code: 'EPERM', further: true }), 'listsRefused');
  });
  test(`case 3, twin: ${file}, every save goes through`, limit, () => clean(tries({ kind: 'listRefused', file, fails: false }), 'listsRefused'));
}

// was Deleted-Chapter-Back, for the merge Doubled-Words too, and for the restore Hidden-Words and Unlisted-Chapter
for (const then of ['delete', 'merge', 'restore'] as const) {
  test(`case 4, Give-Up-Forgets-What-Landed: a save lands unanswered, two more tries fail, and then a ${then}`, limit, async () => {
    for (const how of ['lost', 503, 413] as const) await clean(tries({ kind: 'saveGivenUp', then, how }), 'savesGivenUp');
  });
  test(`case 4, twin: one more try fails before the ${then}, and not two`, limit, () => clean(tries({ kind: 'saveGivenUp', then, tries: 2 }), 'savesGivenUp'));
}

// was Hidden-Words and Unlisted-Chapter. Now the app refuses it (app/core.js refuseNotLoaded, app/vim.js deleteChapterQuiet), or gives no page to type in
const REFUSED = { delete: 'refusedDelete', merge: 'refusedMerge', type: 'refusedType' } as const;
const DONE = { delete: 'emptyThenDelete', merge: 'emptyThenMerge', type: 'emptyThenType' } as const;
/** The new chapter is in the book in the end, on both devices, with what its writer typed in it. */
const keptInBook = (does: keyof typeof REFUSED, o: TriesStep): Script => async (run) => {
  await tries({ kind: 'firstFetchFails', does, ...o })(run);
  assert.equal(run.events[DONE[does]], 0, 'nothing was done to it');
  const [word] = [...run.ledger.written].filter(([x]) => x.startsWith('wB')).at(-1)!;
  for (const d of run.world.all) {
    const order = parseBook(readText(fileOf(d, 'book-a/book.json')))!.chapterOrder;
    assert.ok(order.some((id) => readText(fileOf(d, chapterPath('book-a', id)))!.includes(word)), `${d.name} has ${word} in the book\n${run.steps.join('\n')}`);
  }
};
for (const does of ['delete', 'merge', 'type'] as const) {
  test(`case 5, Delete-Of-A-Chapter-Not-Yet-Here: the first fetch of a new chapter fails, and until it is here a ${does} is refused`, limit, async () => {
    for (const ticks of [1, 4]) await clean(keptInBook(does, { ticks }), REFUSED[does]);
  });
  test(`case 5, twin: the fetch goes through before the ${does}, which is done`, limit, () => clean(tries({ kind: 'firstFetchFails', does, fails: false }), DONE[does]));
}
test('case 5, twin: the chapter not here yet is left alone', limit, () => clean(tries({ kind: 'firstFetchFails', does: 'leave' }), 'emptyThenLeave'));

// was Doubled-Words and Undone-Chapter-Listed
test('case 6, Undone-Split-After-Typing: the new chapter is typed in and synced, and the split undone while the other device holds a list of its own', limit, () =>
  clean(undoes({ kind: 'undoUnderTheirList' }), 'undoesUnderTheirList'));
test('case 6, twin: the other device holds nothing', limit, () => clean(undoes({ kind: 'undoUnderTheirList', meets: false }), 'undoesUnderTheirList'));

for (const action of ['delete', 'merge'] as const) {
  test(`a chapter that goes by a ${action} with the other device's words in it, pulled and not shown, has them kept aside`, limit, async () => {
    for (const meets of [true, false]) await clean(undoes({ kind: 'unseenGone', action, meets }), 'unseenGone');
  });
}

// was a known limit, Undone-Merge-And-Split-Doubles: the undone split left its file, which the delete of the merge could list again
test('a merge is undone while its delete is on the way, and then the split', limit, async () => {
  for (const o of [{}, { meets: false }, { pulls: true }]) await clean(undoes({ kind: 'undoDuringDelete', pulls: false, ...o }), 'undoesDuringDelete');
});
