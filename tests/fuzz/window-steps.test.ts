// The open window: it saves what it holds, and what it takes back goes back. A history that fails
// today for one of the faults of the fourth round is in round-four.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chapterPath } from './lib/books.ts';
import { halves } from './lib/content.ts';
import { cameBack, newGone, owedFaults, remoteMerged, wrote } from './lib/gone.ts';
import { classify, listFaults, moveWords, newLedger, note, type Files } from './lib/oracle.ts';
import { clean, type Script } from './lib/play.ts';
import { fileOf, mintFor, newRun, readText, writeText } from './lib/run.ts';
import { rest, settle } from './lib/settle.ts';
import { addChapter, restoreChapter, sharedBook, tick } from './lib/steps-list.ts';
import { stepStale, stepWindow, type StaleStep } from './lib/steps-window.ts';
import { addBlank, chaptersIn, deleteChapter, look, mergeUp, moveTo, reopen, retitle, savePlace, split, typeAhead, typeIn, undo, windowOn } from './lib/window.ts';

const limit = { timeout: 120_000 };
const files = (o: Record<string, string>): Files => new Map(Object.entries(o).map(([p, text]) => [p, Buffer.from(text)]));
const book = (chapterOrder: string[], removedChapters: string[] = []) => JSON.stringify({ chapterOrder, removedChapters });
const [C1, C2] = [chapterPath('b', 'c1'), chapterPath('b', 'c2')];

test('a word that moved to another chapter is owed once: in both it is doubled, in none it is lost', () => {
  const ledger = newLedger();
  note(ledger, C1, null, '<p>wA1q</p><p>wA2q</p>', 'A');
  moveWords(ledger, ['wA2q'], C2);
  const verdict = (one: string, two: string, order = ['c1', 'c2']) => {
    const { lost, duplicated } = classify(ledger, files({ [C1]: one, [C2]: two, 'b/book.json': book(order) }), []);
    return [lost.map((o) => o.token), duplicated.map((o) => o.token)];
  };
  assert.deepEqual(verdict('wA1q', 'wA2q'), [[], []]);
  assert.deepEqual(verdict('wA1q wA2q', 'wA2q'), [[], ['wA2q']]);
  assert.deepEqual(verdict('wA1q', ''), [['wA2q'], []]);
  // a file no list names is out of the writer's sight
  assert.deepEqual(verdict('wA1q wA2q', 'wA2q', ['c1']), [[], []]);
});

test('a deleted chapter and an undone split must stay out of the list, until somebody writes in them', () => {
  const gone = newGone();
  wrote(gone, C1, 'A', 'delete');
  wrote(gone, C2, 'A', 'undone split');
  const both = files({ [C1]: '', [C2]: '', 'b/book.json': book(['c1', 'c2']) });
  assert.deepEqual(cameBack(gone, 1, files({ 'b/book.json': book([]) })), []);
  assert.deepEqual(cameBack(gone, 2, both).map((v) => v.split(' ')[0]), ['Deleted-Chapter-Back', 'Undone-Chapter-Listed']);
  assert.deepEqual(cameBack(gone, 3, both), [], 'told once');
  wrote(gone, C1, 'B', 'edit');
  gone.told.clear();
  assert.deepEqual(cameBack(gone, 4, both).map((v) => v.split(' ')[0]), ['Undone-Chapter-Listed']);
  wrote(gone, C2, 'B', 'edit');
  gone.told.clear();
  assert.deepEqual(cameBack(gone, 5, both), []);
});

test('a chapter the other device had changed unheard is not deleted for good', () => {
  const gone = newGone();
  wrote(gone, C1, 'B', 'edit');
  wrote(gone, C1, 'A', 'delete');
  assert.deepEqual(cameBack(gone, 1, files({ [C1]: '', 'b/book.json': book(['c1']) })), []);
});

test('a chapter the remote\'s writer deleted has to stay out only once the server has merged that', () => {
  const gone = newGone();
  wrote(gone, C1, 'O', 'delete');
  const back = files({ [C1]: '', 'b/book.json': book(['c1']) });
  assert.deepEqual(cameBack(gone, 1, back), []);
  remoteMerged(gone);
  assert.deepEqual(cameBack(gone, 2, back).map((v) => v.split(' ')[0]), ['Deleted-Chapter-Back']);
});

test('a file may be in no list only when a refused save or delete left it and the list names it as taken out: the undo of a split deletes its own', () => {
  const gone = newGone();
  wrote(gone, C2, 'A', 'undone split');
  const owed = (server: Files) => owedFaults(gone, server, listFaults(server)).map((f) => f.name);
  const named = files({ [C2]: '', 'b/book.json': book([], ['c2']) });
  assert.deepEqual(owed(named), ['Unlisted-Chapter']);
  gone.left.add(C2);
  assert.deepEqual(owed(named), []);
  assert.deepEqual(owed(files({ [C2]: '', 'b/book.json': book([]) })), ['Unlisted-Chapter']);
});

const stale = (o: StaleStep): Script => (run) => stepStale(run, { d: run.world.devices.A, book: 'book-a', ...o });

test('a stale save after the other device added a chapter takes the chapter in', limit, async () => {
  await clean(stale({ kind: 'staleAfterAdd' }), 'stalesAfterAdd');
});

test('a merge and a delete taken back stand, soon and long after, typed in or not', limit, async () => {
  for (const kind of ['undoMerge', 'undoDelete'] as const) {
    for (const wait of ['short', 'long'] as const) {
      for (const typed of [false, true]) await clean(stale({ kind, wait, typed }), kind === 'undoMerge' ? 'undoneMerges' : 'undoneDeletes');
    }
  }
});

test('a split and a merge move words and lose none', limit, async () => {
  await clean(async (run) => {
    const { A, B } = run.world.devices;
    run.steps.push('1. A splits a chapter and runs another into the one above');
    await sharedBook(run, A, 'book-a', 2);
    const w = reopen(run, A, 'book-a')!;
    const [first, second] = chaptersIn(w);
    await typeIn(w, first, `${w.pages.get(first)!}<p>wA9001x</p>`);
    const parts = halves(run.rng, w.pages.get(first)!)!;
    const made = await split(w, first, parts);
    await tick(run, A);
    await tick(run, B);
    assert.match(readText(fileOf(B, chapterPath('book-a', made)))!, /wA9001x/);
    assert.doesNotMatch(readText(fileOf(B, chapterPath('book-a', first)))!, /wA9001x/);
    await mergeUp(w, second);
    await settle(run);
    assert.equal(readText(fileOf(B, chapterPath('book-a', second))), null);
    assert.deepEqual(windowOn(run, A, 'book-a')!.meta.chapterOrder, [first, made]);
  }, null);
});

test('a chapter put back on purpose is no chapter that came back', limit, async () => {
  await clean(async (run) => {
    const { A, B } = run.world.devices;
    run.steps.push('1. A deletes a chapter in its window and B puts it back');
    const [p] = await sharedBook(run, A, 'book-a', 2);
    const w = reopen(run, A, 'book-a')!;
    await deleteChapter(w, chaptersIn(w)[0]);
    await settle(run);
    assert.equal(run.gone.deleted.get(p), 'A');
    await restoreChapter(run, B, p, 'same');
    await settle(run);
    assert.equal(run.gone.deleted.size, 0);
  }, null);
});

test('a window that looks takes in what the other device added, and forgets what it could undo', limit, async () => {
  await clean(async (run) => {
    const { A, B } = run.world.devices;
    run.steps.push('1. B adds a chapter');
    await sharedBook(run, A, 'book-a', 2);
    const w = reopen(run, A, 'book-a')!;
    await stepWindow(run, { d: A, book: 'book-a', how: 'delete' });
    assert.equal(w.undo.length, 1);
    await tick(run, A);
    await tick(run, B);
    const p = await addChapter(run, B, 'book-a');
    await tick(run, B);
    await tick(run, A);
    assert.equal(w.pages.size, 1, 'it has not looked');
    await look(w);
    assert.deepEqual([w.pages.size, w.undo.length], [2, 0]);
    assert.ok(p.endsWith(`${w.meta.chapterOrder.at(-1)}.html`) || p.endsWith(`${w.meta.chapterOrder[0]}.html`));
    await settle(run);
  }, null);
});

test('a save that finds library.json deleted has it back from its spare, and one that finds it torn is a problem', limit, async () => {
  for (const torn of [false, true]) {
    const run = await newRun(3);
    try {
      const { A } = run.world.devices;
      const library = fileOf(A, 'library.json');
      writeText(`${library}.bak`, '{"shelves":[]}');
      writeText(library, torn ? '{"shel' : '{}');
      if (!torn) writeText(library, null);
      await savePlace(windowOn(run, A, 'book-a')!);
      assert.equal(readText(library), JSON.stringify({ shelves: [] }, null, 2), 'the store put the spare back');
      assert.equal(run.world.problems.length, torn ? 1 : 0, run.world.problems.join());
    } finally { await run.world.close(); }
  }
});

/** A chapter added, one moved and the title in one device's window, then the move taken back, with the other two devices to hear of each. */
const listed: Script = async (run) => {
  const { A } = run.world.devices;
  run.steps.push('1. A has a book open that B and C have too');
  await sharedBook(run, A, 'book-a', 2);
  await settle(run);
  const w = reopen(run, A, 'book-a')!;
  const [first, second] = w.meta.chapterOrder;
  const heard = async (what: string, order: string[]) => {
    await settle(run);
    for (const d of run.world.all) assert.deepEqual(JSON.parse(readText(fileOf(d, 'book-a/book.json'))!).chapterOrder.slice(0, order.length), order, `${d.name}: ${what}`);
  };
  const made = await addBlank(w, 1);
  await heard('added', [first, made, second]);
  await moveTo(w, made, 0);
  await heard('moved', [made, first, second]);
  await undo(w);
  await heard('moved back', [first, made, second]);
  await retitle(w, 'Another');
  await settle(run);
  for (const d of run.world.all) assert.equal(JSON.parse(readText(fileOf(d, 'book-a/book.json'))!).title, 'Another', d.name);
};
test('a chapter added or moved in a window, and a new title, reach all of three devices, and the move is taken back', limit, async () => {
  const run = await newRun(1, { three: true });
  try {
    await listed(run);
    assert.deepEqual(run.world.all.map((d) => d.name), ['A', 'B', 'C']);
    assert.deepEqual([...run.world.problems, ...run.world.tally.realOffline], []);
  } finally { await run.world.close(); }
});

test('a chapter let go with words not saved yet, and back by the other device, is what the disk holds: the window owes nothing', limit, async () => {
  const run = await newRun(1);
  try {
    const { A, B } = run.world.devices;
    run.steps.push('1. A has a book open that B has too');
    const [, p] = await sharedBook(run, A, 'book-a', 2);
    await settle(run);
    const w = reopen(run, A, 'book-a')!;
    const id = w.meta.chapterOrder[1];
    typeAhead(w, id, `${w.pages.get(id)}<p>${mintFor(run, 'A')()}</p>`);
    assert.ok(w.unsaved.has(id) && w.fresh.size === 1);
    await deleteChapter(w, id);
    await rest(run);
    await restoreChapter(run, B, p, 'same');
    await rest(run);
    await look(w);
    assert.equal(w.pages.get(id), readText(fileOf(A, p)));
    assert.deepEqual([w.unsaved.has(id), w.fresh.size], [false, 0]);
    // and it can be opened again
    reopen(run, A, 'book-a');
  } finally { await run.world.close(); }
});
