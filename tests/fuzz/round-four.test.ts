// The twelve faults the fourth review of PRs 41 and 42 found, each reached through the harness.
// Each test stays green while its fault is in the product and names the classes it gives; once
// the fault is fixed it goes red, and `fails([...])` becomes `clean(`. The twin under each is the
// same history without the fault's cause, and has to end clean today.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { needsIds } from './lib/asks.ts';
import { clean, fails, type Script } from './lib/play.ts';
import { floodOf, stepFailing, type StuckStep } from './lib/steps-stuck.ts';
import { stepRepeat, type RepeatStep } from './lib/steps-repeat.ts';
import { stepStale, type StaleStep } from './lib/steps-window.ts';

const limit = { timeout: 120_000 };
const stale = (o: StaleStep): Script => (run) => stepStale(run, { d: run.world.devices.A, book: 'book-a', closes: false, ...o });
const failing = (o: StuckStep): Script => (run) => stepFailing(run, { d: run.world.devices.A, ...o });
const repeat = (o: RepeatStep): Script => (run) => stepRepeat(run, { d: run.world.devices.A, book: 'book-a', ...o });

test('item 1, Undone-Split-Comes-Back, soon or long after the undo, typed in or not', limit, async () => {
  for (const wait of ['short', 'long'] as const) {
    for (const typed of [false, true]) await fails(['Doubled-Words', 'Undone-Chapter-Listed'], stale({ kind: 'undoSplit', wait, typed }), 'undoneSplits');
  }
});
test('item 1, twin: a merge taken back leaves no file behind', limit, () => clean(stale({ kind: 'undoMerge', wait: 'long', typed: true }), 'undoneMerges'));

test('item 2, Stale-Window-Brings-Back-A-Delete, saving before the pull', limit, () =>
  fails(['Deleted-Chapter-Back'], stale({ kind: 'staleAfterDelete', pulled: false }), 'stalesAfterDelete'));
test('item 2, Stale-Window-Brings-Back-A-Delete, saving after the pull and closed before it looks', limit, () =>
  fails(['Deleted-Chapter-Back', 'Missing-Chapter'], stale({ kind: 'staleAfterDelete', pulled: true, closes: true }), 'stalesAfterDelete'));
test('item 2, Stale-Window-Brings-Back-A-Delete, the same blind save over a note in book.json', limit, () =>
  fails(['Lost-Words'], stale({ kind: 'staleAfterEdit', pulled: true }), 'stalesAfterEdit'));
test('item 2, twin: a stale save meets a chapter added, which the store holds back', limit, () => clean(stale({ kind: 'staleAfterAdd', pulled: true }), 'stalesAfterAdd'));

test('item 3, Big-Save-Blocks-Its-Chapter', limit, () => fails(['Blocked-By-Old-Save'], failing({ kind: 'bigSave' }), 'bigSaves'));
test('item 3, twin: the picture is small enough', limit, () => clean(failing({ kind: 'bigSave', fails: false }), 'bigSaves'));

test('item 4, Flood-Of-Refused-Saves, for a refusal and for a 429', limit, async () => {
  for (const status of [403, 429] as const) await fails(['Request-Flood'], async (run) => { await floodOf(run, run.world.devices.A, status); }, null);
});
test('item 4, twin: taken, forty files are a call each and the pull', limit, () =>
  clean(async (run) => { assert.ok(await floodOf(run, run.world.devices.A, null) <= 43); }, null));
test('item 4, twin: with two files waiting a refused tick stays under the limit', limit, () =>
  clean(async (run) => { assert.ok(await floodOf(run, run.world.devices.A, 403, 2) >= 5); }, null));

test('item 5, Locked-Page-Stops-The-Pull, the op taken or refused', limit, async () => {
  for (const refused of [false, true]) await fails(['Copy-Every-Tick', 'Pull-Stopped'], failing({ kind: 'lockedPage', refused }), 'lockedPages');
});
test('item 5, twin: the page is free', limit, async () => {
  for (const refused of [false, true]) await clean(failing({ kind: 'lockedPage', refused, fails: false }), 'lockedPages');
});

test('item 6, One-Refused-Fetch-Stops-The-Queue', limit, () => fails(['Queue-Stopped'], failing({ kind: 'refusedFetch' }), 'refusedFetches'));
test('item 6, twin: the fetch is answered', limit, () => clean(failing({ kind: 'refusedFetch', fails: false }), 'refusedFetches'));

test('item 7, Half-Written-Journal-Line', limit, () => fails(['Diverged', 'Lost-Words'], failing({ kind: 'tornJournal' }), 'tornJournals'));
test('item 7, twin: the disk has room', limit, () => clean(failing({ kind: 'tornJournal', fails: false }), 'tornJournals'));

test('item 8, Proxy-Page-Saved-As-A-Chapter', limit, () => fails(['Diverged', 'Proxy-Page-Saved'], failing({ kind: 'proxyPage' }), 'proxyPages'));
test('item 8, twin: nothing between', limit, () => clean(failing({ kind: 'proxyPage', fails: false }), 'proxyPages'));

test('item 9, Repeated-Delete-Removes-A-Put-Back', limit, () => fails(['Lost-Words'], repeat({ kind: 'deleteAgain' }), 'deletesAgain'));
test('item 9, twin: the delete was answered', limit, () => clean(repeat({ kind: 'deleteAgain', fails: false }), 'deletesAgain'));

test('item 10, Server-Forgets-Ids', { ...limit, ...needsIds }, () => fails(['Lost-Words', 'Put-Back-Dropped'], repeat({ kind: 'idsForgotten' }), 'idsForgotten'));
test('item 10, twin: the server still knows them', limit, () => clean(repeat({ kind: 'idsForgotten', fails: false }), 'idsForgotten'));

test('item 11, Upgraded-Save-Called-A-Clash', limit, () => fails(['False-Clash'], repeat({ kind: 'upgradedSave' }), 'upgradedSaves'));
test('item 11, twin: the journal line names its seq', limit, () => clean(repeat({ kind: 'upgradedSave', fails: false }), 'upgradedSaves'));

test('item 12, Restored-Chapter-Loses-Its-File', { ...limit, ...needsIds }, () => fails(['Missing-Chapter'], repeat({ kind: 'restoredTwice', closes: true }), 'restoredTwice'));
test('item 12, twin: the restore was answered', limit, () => clean(repeat({ kind: 'restoredTwice', closes: true, fails: false }), 'restoredTwice'));
