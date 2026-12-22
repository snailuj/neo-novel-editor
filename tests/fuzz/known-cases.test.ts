// The nine cases of the review of PR 41, each a scripted history on the product as it is. A case
// that fails today says which violation it gives, so its test turns red once the product is
// mended: then swap its `fails` for `clean`. Beside each stands a twin without the one thing that
// makes it fail. Cases the save ids of PR 38 mend are run against a server without them too.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newRun, type Run } from './lib/run.ts';
import { settle } from './lib/settle.ts';
import { stepStop, type CrashStep } from './lib/steps-crash.ts';
import { deleteChapter, restoreChapter, restWithBook, sharedBook, stepList, type ListStep } from './lib/steps-list.ts';
import { stepBlocked, stepSameBase } from './lib/steps-walls.ts';
import { stepWords } from './lib/steps-words.ts';
import type { ListTallies } from './lib/list-tallies.ts';
import { classOf } from './lib/violations.ts';
import type { WorldOptions } from './lib/world.ts';

const limit = { timeout: 120_000 };
const SEED = 2;

type Script = (run: Run) => Promise<void>;
interface Out { classes: string[]; said: string }

/** Runs a script whose state `reached` counts; the classes it failed under. */
async function played(script: Script, reached: keyof ListTallies | null, options?: WorldOptions): Promise<Out> {
  const run = await newRun(SEED, options);
  try {
    await script(run);
    const said = `${run.steps.join('\n')}\n${run.found.violations.join('\n')}`;
    if (reached) assert.equal(run.events[reached], 1, `the state was reached\n${said}`);
    assert.deepEqual([run.world.problems, run.world.tally.realOffline], [[], []], said);
    return { classes: [...new Set(run.found.violations.map(classOf))].sort(), said };
  } finally { await run.world.close(); }
}

async function clean(script: Script, reached: keyof ListTallies | null, options?: WorldOptions): Promise<void> {
  const out = await played(script, reached, options);
  assert.deepEqual(out.classes, [], out.said);
}

async function fails(classes: string[], script: Script, reached: keyof ListTallies | null, options?: WorldOptions): Promise<void> {
  const out = await played(script, reached, options);
  assert.deepEqual(out.classes, classes, `${out.classes.length ? 'it fails another way' : 'it no longer fails: say `clean` here'}\n${out.said}`);
}

const list = (o: ListStep): Script => (run) => stepList(run, { d: run.world.devices.A, book: 'book-a', ...o });
const stops = (o: CrashStep): Script => (run) => stepStop(run, { d: run.world.devices.A, book: 'book-a', ...o });
const NO_IDS: WorldOptions = { saveIds: false };

test('case 1, Deleted-Chapter-Comes-Back-Unlisted: fails, a chapter in no list', limit, async () => {
  await fails(['Unlisted-Chapter'], list({ kind: 'deleteAfterLostSave', landed: false }), 'deletesAfterLostSave');
  await fails(['Unlisted-Chapter'], list({ kind: 'deleteDuringSend' }), 'deletesDuringSend');
});

test('case 1, twins: a lost save that had landed passes with save ids, and a plain delete of an edited chapter does', limit, async () => {
  await clean(list({ kind: 'deleteAfterLostSave', landed: true }), 'deletesAfterLostSave');
  await fails(['Unlisted-Chapter'], list({ kind: 'deleteAfterLostSave', landed: true }), 'deletesAfterLostSave', NO_IDS);
  await clean(list({ kind: 'deleteOfEdited' }), 'deletesOfEdited');
});

test('case 2, Put-Back-Chapter-Dropped-Again: passes with save ids, a chapter in no list without', limit, async () => {
  await clean(list({ kind: 'lostListAnswer' }), 'lostListAnswers');
  await fails(['Unlisted-Chapter'], list({ kind: 'lostListAnswer' }), 'lostListAnswers', NO_IDS);
});

test('case 3, Restored-Chapter-Dropped: passes with save ids, a chapter in no list without', limit, async () => {
  await clean(list({ kind: 'restoreAfterLostList' }), 'restoresAfterLostList');
  await fails(['Unlisted-Chapter'], list({ kind: 'restoreAfterLostList' }), 'restoresAfterLostList', NO_IDS);
});

test('case 3, its other half, an add taken back: passes with save ids, a chapter with no file without', limit, async () => {
  await clean(list({ kind: 'undoneAdd' }), 'undoneAdds');
  await fails(['Missing-Chapter'], list({ kind: 'undoneAdd' }), 'undoneAdds', NO_IDS);
});

test('case 4, Restore-Before-Delete-Arrives: fails, a chapter with no file and its words lost', limit, async () => {
  await fails(['Lost-Words', 'Missing-Chapter'], list({ kind: 'earlyRestore' }), 'earlyRestores');
});

test('case 4, twin: put back once the delete has arrived, the chapter stands', limit, async () => {
  await clean(async (run) => {
    const { A, B } = run.world.devices;
    run.steps.push('1. B deletes a chapter and A puts it back after a settle');
    assert.ok(await restWithBook(run, A, 'book-a'));
    const [p] = await sharedBook(run, A, 'book-a', 2);
    await deleteChapter(run, B, p);
    await settle(run);
    await restoreChapter(run, A, p, 'same');
    await settle(run);
    assert.ok((await run.world.serverFiles()).has(p));
  }, null);
});

test('case 5, Resend-Undoes-A-Put-Back: passes with save ids, words lost without', limit, async () => {
  const script: Script = (run) => stepWords(run, { kind: 'beforeResend', d: run.world.devices.A, path: 'book-a/chapters/c1.html' });
  await clean(script, 'putBacksBeforeResend');
  await fails(['Lost-Words', 'Put-Back-Dropped'], script, 'putBacksBeforeResend', NO_IDS);
});

test('case 6, One-Refused-File-Stops-Sync: fails, the other files wait too', limit, async () => {
  await fails(['Blocked-By-One-File'], (run) => stepBlocked(run, { d: run.world.devices.A, path: 'book-a/cover.png', other: 'notes.md' }), 'blockedFiles');
});

test('case 7, Put-Back-Note-Lost: fails on either side of the delete, a chapter in no list', limit, async () => {
  for (const outlived of ['my-edit', 'their-edit'] as const) {
    await fails(['Unlisted-Chapter'], stops({ kind: 'outlivedDelete', outlived }), 'crashesAfterOutlivedDelete');
    await clean(stops({ kind: 'outlivedDelete', outlived, stops: false }), 'crashesAfterOutlivedDelete');
  }
});

test('case 8, Pull-Line-Trusted-Too-Early: fails, the other device\'s words lost', limit, async () => {
  for (const code of ['EPERM', 'EBUSY'] as const) await fails(['Lost-Words'], stops({ kind: 'lockedCopy', code }), 'crashesWithLockedCopy');
  await clean(stops({ kind: 'lockedCopy', stops: false }), 'crashesWithLockedCopy');
});

test('case 9, Unsaved-Copy-Deleted-Twice: fails, the server\'s copy gone though the chapter clashed', limit, async () => {
  await fails(['Unsaved-Copy-Gone'], stops({ kind: 'unsavedCopy' }), 'crashesWithUnsavedCopy');
  await clean(stops({ kind: 'unsavedCopy', stops: false }), 'crashesWithUnsavedCopy');
});

test('a 412 on the version sent: a page is kept aside and let go, a list goes out again at every tick', limit, async () => {
  const of = (path: string): Script => (run) => stepSameBase(run, { d: run.world.devices.A, path, other: 'wiki/Harbour.html' });
  await clean(of('notes.md'), 'sameBaseRefusals');
  await fails(['Resent-Every-Tick'], of('book-a/book.json'), 'sameBaseRefusals');
  await fails(['Resent-Every-Tick'], of('library.json'), 'sameBaseRefusals');
});
