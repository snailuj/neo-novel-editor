// Darlings changed on two devices are merged entry by entry (src/store/sync/lists.ts mergeDarlings):
// what either added stays, and what either threw away goes. The ledger fails an entry that comes back
// by nobody's doing, and a passage that stands there more often than the devices put it there.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LATEST } from './lib/actions.ts';
import { chapterPath } from './lib/books.ts';
import { lockFile } from './lib/device-disk.ts';
import { note, wordsIn } from './lib/oracle.ts';
import { clean, played, type Script } from './lib/play.ts';
import { detail, fileOf, mintFor, readText, writeText, type Run } from './lib/run.ts';
import { rest, settle } from './lib/settle.ts';
import { tick } from './lib/steps-list.ts';
import { acts, opened, takesBack } from './lib/steps-undo.ts';
import { sidePath, writeSide, type Entry } from './lib/window-sides.ts';
import { deleteToDarlings, footnoteOut, pageOf, reopen, savePlace, type Win } from './lib/window.ts';
import { runHistory } from './sync-history.ts';

const limit = { timeout: 180_000 };
const BOOK = 'book-a';
const DARLINGS = sidePath(BOOK, 'darlings');
const last = (w: Win) => w.meta.chapterOrder.at(-1)!;
/** What A and B do, then two settles. */
const inA = (does: (run: Run) => Promise<unknown>): Script => async (run) => { await does(run); await settle(run); await settle(run); };

// ---- Darlings on two devices ----
const bothRest = async (run: Run) => { assert.ok(await rest(run)); };

/** The window's writer changes the list by hand. */
async function lists(w: Win, now: Entry[]): Promise<void> {
  const { darlings } = w.sides;
  note(w.run.ledger, DARLINGS, JSON.stringify(darlings.now), JSON.stringify(now), w.d.name);
  darlings.now = now;
  assert.equal(await writeSide(w, 'darlings'), true);
}
/** An entry with a word of its own, on top; the word. */
async function adds(w: Win): Promise<string> {
  const word = mintFor(w.run, w.d.name)();
  await lists(w, [{ id: `d-${w.run.chapters += 1}`, html: `<p>${word}</p>` }, ...w.sides.darlings.now]);
  detail(w.run, `${w.d.name} puts ${word} in Darlings`);
  return word;
}
const holding = (word: string) => (e: Entry) => String(e.html).includes(word);
async function throwsAway(w: Win, word: string): Promise<void> {
  assert.ok(w.sides.darlings.now.some(holding(word)), 'the entry is there to throw away');
  await lists(w, w.sides.darlings.now.filter((e) => !holding(word)(e)));
  detail(w.run, `${w.d.name} throws ${word} away from Darlings`);
}
const onServer = async (run: Run) => wordsIn((await run.world.serverFiles()).get(DARLINGS)!.toString('utf8'));
/** Straight to A's disk, past its window: what a fault would do. */
async function plantsIn(run: Run, change: (list: Entry[]) => Entry[]): Promise<void> {
  const { A } = run.world.devices;
  const file = fileOf(A, DARLINGS);
  await A.sync.write([''], () => writeText(file, JSON.stringify(change(JSON.parse(readText(file)!) as Entry[]))));
  reopen(run, A, BOOK);
  detail(run, 'a fault changes Darlings');
}

// ---- both devices change the list ----

type First = 'A' | 'B';
/** Both have the book open and one entry in Darlings, `was`; each changes the list unheard, and `first` sends first. */
const apart = (first: First, then: (run: Run, at: { a: Win; b: Win; was: string }) => Promise<unknown>, after: (run: Run) => Promise<unknown> = async () => {}): Script => inA(async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A and B have a book open');
  const a = await opened(run, A, BOOK);
  const was = await adds(a);
  await bothRest(run);
  await then(run, { a, b: reopen(run, B, BOOK)!, was });
  for (const d of first === 'A' ? [A, B] : [B, A]) await tick(run, d);
  await bothRest(run);
  await after(run);
});
for (const first of ['A', 'B'] as const) {
  test(`an entry added on each device, ${first} sends first: both stand`, limit, async () => {
    let made: string[] = [];
    await clean(apart(first, async (_run, { a, b, was }) => { made = [was, await adds(a), await adds(b)]; },
      async (run) => assert.deepEqual((await onServer(run)).sort(), made.sort())), null);
  });
  test(`one thrown away on A and one added on B, ${first} sends first: the one stays away, the other stands`, limit, async () => {
    let added = '';
    await clean(apart(first, async (_run, { a, b, was }) => { await throwsAway(a, was); added = await adds(b); },
      async (run) => assert.deepEqual(await onServer(run), [added])), null);
  });
  // told by the ledger alone, for a fault of the merge
  test(`the same with nothing asserted but by the ledger, ${first} sends first`, limit, async () => {
    await clean(apart(first, async (_run, { a, b }) => { await adds(a); await adds(b); }), null);
    await clean(apart(first, async (_run, { a, b, was }) => { await throwsAway(a, was); await adds(b); }), null);
  });
  test(`a chapter sent there is taken back on A while B adds an entry, ${first} sends first`, limit, () => clean(inA(async (run) => {
    const { A, B } = run.world.devices;
    run.steps.push('1. A and B have a book open');
    const a = await opened(run, A, BOOK);
    await deleteToDarlings(a, last(a));
    await bothRest(run);
    const b = reopen(run, B, BOOK)!;
    assert.equal(await takesBack(a), true);
    const added = await adds(b);
    for (const d of first === 'A' ? [A, B] : [B, A]) await tick(run, d);
    await bothRest(run);
    assert.deepEqual(await onServer(run), [added]);
  }), 'windowUndoes'));
}

// ---- Thrown-Away-Entry-Back ----

const BACK = 'Thrown-Away-Entry-Back';
const classesOf = async (script: Script) => (await played(script, null)).classes;
/** B changes the entry, and still calls it the same. */
const changes = (w: Win, word: string) => lists(w, w.sides.darlings.now.map((e) => (holding(word)(e) ? { ...e, chapterId: last(w) } : e)));
test(`${BACK}: an entry thrown away on one device is there again once both have synced; twin: it is not`, limit, async () => {
  const thrown = (planted: boolean) => apart('A', async (run, { a, was }) => {
    const [entry] = a.sides.darlings.now.filter(holding(was));
    await throwsAway(a, was);
    if (planted) { await bothRest(run); await plantsIn(run, (list) => [entry, ...list]); }
  });
  assert.deepEqual(await classesOf(thrown(true)), [BACK]);
  assert.deepEqual(await classesOf(thrown(false)), []);
});
test(`${BACK}: one that B had changed unheard may be back as B left it, and not as A threw it away`, limit, async () => {
  const changed = (as: 'B left it' | 'A had it') => apart('A', async (run, { a, b, was }) => {
    const [entry] = a.sides.darlings.now.filter(holding(was));
    await throwsAway(a, was);
    await changes(b, was);
    const [left] = b.sides.darlings.now.filter(holding(was));
    for (const d of [run.world.devices.A, run.world.devices.B]) await tick(run, d);
    await bothRest(run);
    await plantsIn(run, (list) => [as === 'A had it' ? entry : left, ...list.filter((e) => !holding(was)(e))]);
  });
  assert.deepEqual(await classesOf(changed('B left it')), []);
  assert.deepEqual(await classesOf(changed('A had it')), [BACK]);
});
test(`${BACK}: one that an undo took out and a redo put back is there by the writer's doing`, limit, async () => {
  const redone = (again: boolean): Script => inA(async (run) => {
    run.steps.push('1. A has a book open that B has too');
    const w = await opened(run, run.world.devices.A, BOOK);
    await acts(w, 'darlings', last(w));
    const [entry] = w.sides.darlings.now;
    await bothRest(run);
    assert.equal(await takesBack(w), true);
    if (again) assert.equal(await takesBack(w, true), true);
    else { await bothRest(run); await plantsIn(run, (list) => [entry, ...list]); }
  });
  assert.deepEqual(await classesOf(redone(true)), []);
  assert.deepEqual(await classesOf(redone(false)), [BACK]);
});

test(`${BACK}: one that A threw away may be put back by a redo of B, and by nothing else`, limit, async () => {
  const redone = (by: 'B' | 'a fault'): Script => inA(async (run) => {
    const { A, B } = run.world.devices;
    run.steps.push('1. A and B have a book open');
    const b = await opened(run, B, BOOK);
    await acts(b, 'darlings', last(b));
    const [entry] = b.sides.darlings.now;
    await bothRest(run);
    await throwsAway(reopen(run, A, BOOK)!, wordsIn(String(entry.html))[0]);
    assert.equal(await takesBack(b), true);
    await bothRest(run);
    assert.deepEqual(await onServer(run), [], 'both have it out of the list');
    if (by === 'B') assert.equal(await takesBack(b, true), true);
    else await plantsIn(run, (list) => [entry, ...list]);
    await bothRest(run);
    assert.ok((await onServer(run)).length, 'it is back');
  });
  assert.deepEqual(await classesOf(redone('B')), []);
  assert.ok((await classesOf(redone('a fault'))).includes(BACK));
});

// ---- the same passage, sent by both ----

const times = (run: Run, word: string) => wordsIn(readText(fileOf(run.world.devices.B, DARLINGS))!).filter((x) => x === word).length;
/** The last paragraph of a chapter goes to Darlings from B's window, as a footnote taken out does; its last word. */
async function sendsPart(run: Run, id: string): Promise<string> {
  const w = reopen(run, run.world.devices.B, BOOK)!;
  const page = pageOf(w, id);
  const at = page.lastIndexOf('<p>');
  await footnoteOut(w, id, [page.slice(0, at), page.slice(at)]);
  detail(run, `B sends the last paragraph of ${id} to Darlings`);
  return wordsIn(page).at(-1)!;
}
/** How A's own entry for a chapter comes to be there after an undo: a redo puts it back, that is done over and over, or the disk refuses the undone chapter's page, and the entry stays. */
type Own = 'redone' | 'redone twice' | 'undo refused';
const HOW: Record<Own, (run: Run, w: Win, id: string) => Promise<unknown>> = {
  async redone(_run, w) { assert.equal(await takesBack(w), true); assert.equal(await takesBack(w, true), true); },
  async 'redone twice'(run, w, id) { await HOW.redone(run, w, id); await HOW.redone(run, w, id); },
  async 'undo refused'(run, w, id) {
    const lock = lockFile(fileOf(w.d, chapterPath(BOOK, id)), 'EBUSY');
    try { assert.equal(await takesBack(w), true); } finally { lock.release(); }
    assert.ok(lock.stopped() > 0, 'the page was refused');
    await savePlace(w);
  },
};
/** A sends a chapter to Darlings, and its entry stands after an undo; B, whose device has the chapter still, or again, sends the last paragraph of it (`both`), before A's undo or after. `then` hears a word of that paragraph. */
const sentByBoth = (own: Own, both: 'before' | 'after' | 'no', then: (run: Run, word: string) => Promise<unknown> = async () => {}): Script => inA(async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A has a book open that B has too');
  const w = await opened(run, A, BOOK);
  const id = last(w);
  let word = wordsIn(pageOf(w, id)).at(-1)!;
  await acts(w, 'darlings', id);
  if (both === 'before') word = await sendsPart(run, id);
  await HOW[own](run, w, id);
  if (both === 'after') { if (own === 'undo refused') await bothRest(run); word = await sendsPart(run, id); }
  for (const d of [B, A]) await tick(run, d);
  await bothRest(run);
  assert.equal(times(run, word), both === 'no' ? 1 : 2, `an entry from each\n${run.steps.join('\n')}`);
  await then(run, word);
});
const twice = (run: Run, word: string) => plantsIn(run, (list) => [...list, { id: 'd-planted', html: `<p>${word}</p>` }]);
const BOTH: [Own, 'before' | 'after'][] = [['redone', 'before'], ['redone', 'after'], ['redone twice', 'before'], ['redone twice', 'after'], ['undo refused', 'after']];
for (const [own, both] of BOTH) {
  test(`a passage A sent (${own}) and B sent too, ${both} that, stands in Darlings once for each, and once more fails`, limit, async () => {
    await clean(sentByBoth(own, both), null);
    assert.deepEqual(await classesOf(sentByBoth(own, both, twice)), ['Doubled-Words']);
  });
}
for (const own of ['redone', 'redone twice', 'undo refused'] as const) {
  test(`a passage A alone sent (${own}) stands there once, and its entry doubled fails`, limit, async () => {
    await clean(sentByBoth(own, 'no'), null);
    assert.deepEqual(await classesOf(sentByBoth(own, 'no', twice)), ['Doubled-Words']);
  });
}
test('a passage that a redo by A alone put in Darlings is on no page: one that holds it too fails', limit, async () => {
  const onPage = async (run: Run, word: string) => {
    const { A } = run.world.devices;
    const file = fileOf(A, chapterPath(BOOK, reopen(run, A, BOOK)!.meta.chapterOrder[0]));
    await A.sync.write([''], () => writeText(file, `${readText(file)}<p>${word}</p>`));
    reopen(run, A, BOOK);
  };
  assert.deepEqual(await classesOf(sentByBoth('redone', 'no', onPage)), ['Doubled-Words']);
});

// the merge leaves an entry of each device for one passage: a redo beside the other's entry, and an undo whose page the disk refused
// played as before the latest kinds of step came, by which each was found
for (const seed of [420012, 420120, 420398]) {
  test(`seed ${seed} ends clean`, limit, async () => { const { violations } = await runHistory(seed, { without: LATEST }); assert.deepEqual(violations, []); });
}
