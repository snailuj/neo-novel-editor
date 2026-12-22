// The nine cases of the review of PR 41, each a scripted history that has to end clean. They were
// written on eb3a9ad, where each of them failed; the classes it failed under are in its title.
// The ones the save ids of PR 38 bear on also run against a server without the ids: the device
// has to come out clean there by itself.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, fails, type Script } from './lib/play.ts';
import { settle } from './lib/settle.ts';
import { stepStop, type CrashStep } from './lib/steps-crash.ts';
import { deleteChapter, restoreChapter, restWithBook, sharedBook, stepList, type ListStep } from './lib/steps-list.ts';
import { stepBlocked, stepSameBase } from './lib/steps-walls.ts';
import { stepWords } from './lib/steps-words.ts';
import type { WorldOptions } from './lib/world.ts';

const limit = { timeout: 120_000 };

const list = (o: ListStep): Script => (run) => stepList(run, { d: run.world.devices.A, book: 'book-a', ...o });
const stops = (o: CrashStep): Script => (run) => stepStop(run, { d: run.world.devices.A, book: 'book-a', ...o });
const NO_IDS: WorldOptions = { saveIds: false };
const BOTH: WorldOptions[] = [{}, NO_IDS];

test('case 1, Deleted-Chapter-Comes-Back-Unlisted (Unlisted-Chapter)', limit, async () => {
  await clean(list({ kind: 'deleteAfterLostSave', landed: false }), 'deletesAfterLostSave');
  await clean(list({ kind: 'deleteDuringSend' }), 'deletesDuringSend');
});

test('case 1, twins: a lost save that had landed, with save ids and without, and a plain delete of an edited chapter', limit, async () => {
  for (const o of BOTH) await clean(list({ kind: 'deleteAfterLostSave', landed: true }), 'deletesAfterLostSave', o);
  await clean(list({ kind: 'deleteOfEdited' }), 'deletesOfEdited');
});

test('case 2, Put-Back-Chapter-Dropped-Again (Unlisted-Chapter), with save ids and without', limit, async () => {
  for (const o of BOTH) await clean(list({ kind: 'lostListAnswer' }), 'lostListAnswers', o);
});

test('case 3, Restored-Chapter-Dropped (Unlisted-Chapter), with save ids and without', limit, async () => {
  for (const o of BOTH) await clean(list({ kind: 'restoreAfterLostList' }), 'restoresAfterLostList', o);
});

test('case 3, its other half, an add taken back (Missing-Chapter), with save ids and without', limit, async () => {
  for (const o of BOTH) await clean(list({ kind: 'undoneAdd' }), 'undoneAdds', o);
});

test('case 4, Restore-Before-Delete-Arrives (Lost-Words, Missing-Chapter)', limit, async () => {
  await clean(list({ kind: 'earlyRestore' }), 'earlyRestores');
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

test('case 5, Resend-Undoes-A-Put-Back (Lost-Words, Put-Back-Dropped), with save ids and without', limit, async () => {
  for (const o of BOTH) await clean((run) => stepWords(run, { kind: 'beforeResend', d: run.world.devices.A, path: 'book-a/chapters/c1.html' }), 'putBacksBeforeResend', o);
});

test('case 6, One-Refused-File-Stops-Sync (Blocked-By-One-File)', limit, async () => {
  await clean((run) => stepBlocked(run, { d: run.world.devices.A, path: 'book-a/cover.png', other: 'notes.md' }), 'blockedFiles');
});

test('case 7, Put-Back-Note-Lost (Unlisted-Chapter), on either side of the delete, with a stop and without', limit, async () => {
  for (const outlived of ['my-edit', 'their-edit'] as const) {
    for (const stop of [true, false]) await clean(stops({ kind: 'outlivedDelete', outlived, stops: stop }), 'crashesAfterOutlivedDelete');
  }
});

test('case 8, Pull-Line-Trusted-Too-Early (Lost-Words), with a stop and without', limit, async () => {
  for (const code of ['EPERM', 'EBUSY'] as const) await clean(stops({ kind: 'lockedCopy', code }), 'crashesWithLockedCopy');
  await clean(stops({ kind: 'lockedCopy', stops: false }), 'crashesWithLockedCopy');
});

test('case 9, Unsaved-Copy-Deleted-Twice (Unsaved-Copy-Gone), with a stop and without', limit, async () => {
  for (const stop of [true, false]) await clean(stops({ kind: 'unsavedCopy', stops: stop }), 'crashesWithUnsavedCopy');
});

// No library server gives this answer: server/tree.ts:474 refuses as stale only a base that is not
// the current version, and names the current one (:379, :473, :480, :520).
test('a 412 on the version sent, from something in between: a page is let go, a list still goes out at every tick', limit, async () => {
  const of = (path: string): Script => (run) => stepSameBase(run, { d: run.world.devices.A, path, other: 'wiki/Harbour.html' });
  await clean(of('notes.md'), 'sameBaseRefusals');
  await fails(['Resent-Every-Tick'], of('book-a/book.json'), 'sameBaseRefusals');
  await fails(['Resent-Every-Tick'], of('library.json'), 'sameBaseRefusals');
});
