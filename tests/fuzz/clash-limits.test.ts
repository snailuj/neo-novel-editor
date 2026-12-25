// The two clashes over one chapter that are known limits each with a count of its own
// (lib/limits.ts). Each is reached by a script that ends clean but for that count, and has a twin
// for each thing the limit asks for: with that one thing otherwise, the doubling fails.
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { chapterPath } from './lib/books.ts';
import { failOnce, lockFile } from './lib/device-disk.ts';
import { wrote } from './lib/gone.ts';
import { lettingGo } from './lib/old-copy.ts';
import { wordsIn } from './lib/oracle.ts';
import { clean, limited, played, type Script } from './lib/play.ts';
import { detail, fileOf, mintFor, readText, writeText, type Run } from './lib/run.ts';
import { adds, cutAtEnd, doubled, last, plants, splitAt, splits, wordOf } from './lib/scripted.ts';
import { clashesOf, copyOf, rest, settle } from './lib/settle.ts';
import { sharedBook, tick } from './lib/steps-list.ts';
import { typesAhead } from './lib/steps-trouble.ts';
import { addBlank, closeWindow, copyOn, deleteChapter, deleteToDarlings, look, mergeUp, redo, reopen, savePlace, undo, typeIn, type Win } from './lib/window.ts';

const limit = { timeout: 120_000 };
const UNDONE = 'Undone-Split-Against-A-Merge';

/** Words of a story: one the split took to the new chapter, one that stayed, one of the chapter above, and the one B typed. */
interface Words { went: string; stayed: string; above: string; typed: string }
type Then = (run: Run, words: Words) => Promise<unknown>;

interface UndoneSplit {
  /** Which is done first: the undo of the split, or the merge of the chapter it made. */
  first?: 'undo' | 'merge';
  /** What the second had heard of the first: nothing, or its device had it and its window had not looked. */
  heard?: boolean;
  /** B puts no blank chapter in between, so the new one goes back to where its words came from. */
  home?: boolean;
  /** B types in the new chapter before it runs it up. */
  types?: boolean;
  /** B takes its merge back; or A does it all, and B nothing. */
  back?: boolean; alone?: boolean;
  /** The disk refuses a save of the undo, or of the merge, once: the page above's, which the next flush puts there. */
  stopped?: 'undo' | 'merge';
  then?: Then;
}
/** A splits its last chapter, and both have that. A takes it back, and B runs the new chapter into a blank one it has put above it. */
const undoneSplit = ({ first = 'undo', heard = false, back = false, alone = false, types = false, home = false, stopped, then = async () => {} }: UndoneSplit): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A and B have a book open');
  for (const p of await sharedBook(run, A, 'book-a', 2)) { await adds(run, A, p); await adds(run, A, p); }
  await rest(run);
  const w = reopen(run, A, 'book-a')!;
  const id = last(w);
  const made = await splits(w);
  const words = { went: wordsIn(w.pages.get(made)!)[0], stayed: wordsIn(w.pages.get(id)!)[0], above: wordOf(w, 0), typed: '' };
  await rest(run);
  const theirs = alone ? w : reopen(run, B, 'book-a')!;
  const refusing = async (by: Win, at: string, does: () => Promise<unknown>) => {
    const lock = failOnce(fileOf(by.d, chapterPath('book-a', at)), 'rename', 'EBUSY');
    await does();
    assert.equal(lock.stopped(), 1, 'the disk refused a save');
    lock.release();
    await savePlace(by);
  };
  const undoes = async () => {
    const does = async () => { assert.equal(await undo(w), 'split'); detail(run, 'A takes the split back'); };
    if (stopped !== 'undo') { await does(); return; }
    // the undo writes this page too, for a save of it is owed
    typesAhead(w, w.meta.chapterOrder[0]);
    await refusing(w, w.meta.chapterOrder[0], does);
  };
  const merges = async () => {
    if (types) words.typed = typesAhead(theirs, made);
    if (!home) await addBlank(theirs, theirs.meta.chapterOrder.indexOf(made));
    const above = theirs.meta.chapterOrder[theirs.meta.chapterOrder.indexOf(made) - 1];
    if (stopped === 'merge') await refusing(theirs, above, () => mergeUp(theirs, made)); else await mergeUp(theirs, made);
    detail(run, `${theirs.d.name} runs ${made} into ${above}`);
  };
  const [one, two] = first === 'undo' ? [undoes, merges] : [merges, undoes];
  if (alone) { await undoes(); await redo(w); await merges(); } else {
    await one();
    if (heard) { await rest(run); assert.equal(readText(fileOf(B, chapterPath('book-a', made))), null, 'the file is gone from B\'s disk'); }
    await two();
  }
  if (back) assert.equal(await undo(theirs), 'merge');
  await rest(run);
  await then(run, words);
  await settle(run);
};
/** One word more than the story makes: before the settle, or once it is over. It goes on A's first page, but one that never changed chapters goes on its own, for only there is it counted. */
const planted = async (o: UndoneSplit, which: keyof Words, late = false) => {
  let word = '';
  const out = await doubled(() => word, undoneSplit({ ...o, then: async (run, words) => {
    word = words[which];
    if (late) await settle(run);
    await plants(run, which === 'stayed' ? run.ledger.written.get(word)! : chapterPath('book-a', reopen(run, run.world.devices.A, 'book-a')!.meta.chapterOrder[0]), word);
  } }));
  assert.equal(out.said.match(/Doubled-Words step/g)!.length, 1, out.said);
  return out;
};

test(`${UNDONE}, a known limit: one device takes a split back, and the other, not having heard, runs the new chapter into the one above it`, limit, async () => {
  for (const first of ['undo', 'merge'] as const) await limited(UNDONE, undoneSplit({ first }));
});
test(`${UNDONE}: and when that merge is taken back`, limit, () => limited(UNDONE, undoneSplit({ back: true })));
test(`${UNDONE}: the second had heard of the split being taken back, though its window had not looked: the same doubling fails`, limit, async () => {
  const out = await played(undoneSplit({ heard: true }), null);
  assert.deepEqual([out.classes, out.limits], [['Doubled-Words'], []], out.said);
});
test(`${UNDONE}: one device alone does all of it: clean, and a word doubled there fails`, limit, async () => {
  await clean(undoneSplit({ alone: true }), null);
  assert.deepEqual((await planted({ alone: true }, 'went')).limits, []);
});
test(`${UNDONE} covers the words of the new chapter alone: one that stayed in the old one doubled there fails, and one of the chapter above`, limit, async () => {
  for (const first of ['undo', 'merge'] as const) for (const which of ['stayed', 'above'] as const) assert.deepEqual((await planted({ first }, which)).limits, [UNDONE]);
});
test(`${UNDONE} covers what both had in it: one the other device typed there, which no undo brought back, fails when it is doubled`, limit, async () => {
  assert.ok(!(await planted({ types: true }, 'typed')).limits.includes(UNDONE));
});
test(`${UNDONE}: a word that stands three times fails, before the settle or after it`, limit, async () => {
  assert.deepEqual((await planted({}, 'went')).limits, []);
  assert.deepEqual((await planted({}, 'went', true)).limits, [UNDONE]);
});
test(`${UNDONE} is over at the settle: with nothing doubled by then, a word doubled there later fails`, limit, async () => {
  await clean(undoneSplit({ home: true }), null);
  assert.deepEqual((await planted({ home: true }, 'went', true)).limits, []);
});
test(`${UNDONE}: a save of either was refused, so what stands twice is Half-Saved-Undo-Doubles or Refused-Merge-Leaves-A-Chapter-That-Returns, and fails`, limit, async () => {
  for (const first of ['undo', 'merge'] as const) for (const stopped of ['undo', 'merge'] as const) {
    const out = await played(undoneSplit({ first, stopped }), null);
    assert.ok(out.classes.includes('Doubled-Words') && !out.limits.includes(UNDONE), out.said);
  }
});

const OLD = 'Old-Copy-Outlives-A-Split-And-Delete';
/** Words of that story: one the split took to the new chapter, one that stayed, and one of the chapter above. */
interface OldWords { went: string; stayed: string; above: string }

interface OldCopy {
  /** What keeps the shortened chapter off the server: its refusal, a file another program holds on B, the two at once, a request that is lost each time, or nothing. */
  keeps?: 'refusal' | 'lock' | 'both' | 'lost' | 'nothing' | 'mended';
  /** How the chapter goes from B's book, and from A's. */
  mine?: 'delete' | 'darlings' | 'merge' | 'redone'; other?: 'delete' | 'darlings' | 'merge' | 'nothing';
  /** A has B's list and the new chapter by then, for only the old one's newer page was refused to it. */
  heard?: boolean;
  /** A lets the chapter go, and has it back, before B splits it, and B has heard of that. */
  told?: boolean;
  /** B puts the chapter back once its delete has landed. */
  back?: boolean;
  /** A fault names the chapter in A's list again, once B's list without it has come. */
  relisted?: boolean;
  /** The old copy goes up because a fault wrote A's file, and not because A's list names it. */
  written?: boolean;
  then?(run: Run, words: OldWords): Promise<unknown>;
}
const lets = { delete: deleteChapter, darlings: deleteToDarlings, merge: mergeUp, redone: async (w: Win, id: string) => { await deleteChapter(w, id); await undo(w); await redo(w); }, nothing: async () => {} };
/** What a story goes on with: A's window and B's, and the chapter both have. */
interface Stage { run: Run; w: Win; theirs: Win; id: string; p: string }
const notNow = (on: 'put' | 'get', p: string) => ({ path: p, on, answer: () => ({ status: 503 as const, body: '<h1>Not now</h1>' }) });
const typesFirst = ({ run, theirs, id }: Stage) => typeIn(theirs, id, `<p>${mintFor(run, 'B')()}</p>${theirs.pages.get(id)!}`);
const isWalled = (keeps: OldCopy['keeps']) => ['refusal', 'both', 'mended'].includes(keeps!);

/** B splits the chapter, with this in the way of what is left of it. */
async function splitsUnder(at: Stage, keeps: OldCopy['keeps']): Promise<{ made: string; words: OldWords }> {
  const { run, w, theirs, id, p } = at;
  const B = theirs.d;
  if (isWalled(keeps)) B.link.wall = notNow('put', p);
  if (keeps === 'lost') B.link.again = { kind: 'drop-before', on: 'put', path: p, left: 100 };
  // what the server refuses then is the whole page, with a word more
  if (keeps === 'both') await typesFirst(at);
  const lock = keeps === 'lock' || keeps === 'both' ? lockFile(fileOf(B, p), 'EBUSY') : null;
  const words = { went: wordsIn(cutAtEnd(theirs, id)[1]).at(-1)!, stayed: wordsIn(theirs.pages.get(id)!)[1], above: wordOf(w, -2) };
  const made = await splitAt(theirs, id);
  detail(run, `B splits ${id}, making ${made}, and sends that; in the way of ${id}: ${keeps}`);
  await tick(run, B);
  if (lock) assert.ok(lock.stopped() > 0 && readText(fileOf(B, p))!.includes(words.went), 'the file is the whole page');
  lock?.release();
  if (keeps === 'mended') { B.link.wall = null; await tick(run, B); }
  return { made, words };
}
/** A gets B's list and the new chapter, and not the newer page of the old one. */
async function hearsOfSplit({ run, w, p }: Stage, made: string): Promise<void> {
  w.d.link.wall = notNow('get', p);
  await tick(run, w.d);
  assert.ok(readText(fileOf(w.d, chapterPath('book-a', made))) !== null, 'A has the new chapter');
  w.d.link.wall = null;
}
/** B lets the chapter go, and its list alone goes up: the file's delete waits for the save before it, or is lost with the line. */
async function sendsListAlone({ run, theirs, id, p }: Stage, { keeps, mine }: Pick<OldCopy, 'keeps' | 'mine'>): Promise<void> {
  await lets[mine!](theirs, id);
  detail(run, `B lets ${id} go: ${mine}`);
  if (keeps !== 'refusal' && keeps !== 'lost') theirs.d.link.again = { kind: 'drop-before', on: 'remove', path: p, left: 100 };
  await tick(run, theirs.d);
}
/** A fault names the chapter in A's list again. */
async function namesAgain({ run, w: { d: A }, id, p }: Stage): Promise<void> {
  const list = fileOf(A, 'book-a/book.json');
  const { removedChapters = [], ...book } = JSON.parse(readText(list)!) as { chapterOrder: string[]; removedChapters?: string[] };
  assert.ok(!book.chapterOrder.includes(id) && readText(fileOf(A, p)), 'A has the file, and its list has let it go');
  await A.sync.write([''], () => writeText(list, JSON.stringify({ ...book, chapterOrder: [...book.chapterOrder, id], removedChapters: removedChapters.filter((c) => c !== id) })));
  detail(run, `a fault names ${id} in A's list again`);
  await tick(run, A);
}
const goesFromA = async ({ run, w, id }: Stage, other: keyof typeof lets) => { await lets[other](w, id); detail(run, `A lets ${id} go: ${other}`); await tick(run, w.d); };

/** B types in the last chapter and sends it, then splits it, and only the list and the new chapter go up; B deletes the old one. A, not having heard, lets the chapter go too, and gets B's newer one back; and B's delete lands. */
const oldCopy = ({ keeps = 'refusal', mine = 'delete', other = 'darlings', heard, told, back, relisted, written, then = async () => {} }: OldCopy): Script => async (run) => {
  const { A, B } = run.world.devices;
  run.steps.push('1. A and B have a book open');
  for (const page of await sharedBook(run, A, 'book-a', 3)) { await adds(run, A, page); await adds(run, A, page); }
  await rest(run);
  const [w, theirs] = [reopen(run, A, 'book-a')!, reopen(run, B, 'book-a')!];
  const at: Stage = { run, w, theirs, id: last(w), p: chapterPath('book-a', last(w)) };
  await typesFirst(at);
  await tick(run, B);
  if (told) { await goesFromA(at, other); await tick(run, B); assert.ok(readText(fileOf(A, at.p)), 'A has it back'); }
  const { made, words } = await splitsUnder(at, keeps);
  if (heard) await hearsOfSplit(at, made);
  await sendsListAlone(at, { keeps, mine });
  if (told) await tick(run, A); else await goesFromA(at, other);
  if (relisted) await namesAgain(at);
  Object.assign(B.link, { wall: null, again: null });
  // the delete lands; a tick would bring the list that names the chapter too
  await B.sync.push();
  if (back) { assert.equal(await undo(theirs), 'delete'); detail(run, `B puts ${at.id} back`); }
  if (written) { await A.sync.write([''], () => writeText(fileOf(A, at.p), `${readText(fileOf(A, at.p))!}\n`)); detail(run, `a fault writes ${at.id} on A`); }
  await rest(run);
  await then(run, words);
  await settle(run);
};
const oldPlanted = async (o: OldCopy, which: keyof OldWords, late = false) => {
  let word = '';
  const out = await doubled(() => word, oldCopy({ ...o, then: async (run, words) => {
    word = words[which];
    if (late) await settle(run);
    const first = chapterPath('book-a', reopen(run, run.world.devices.A, 'book-a')!.meta.chapterOrder[0]);
    await plants(run, which === 'above' ? run.ledger.written.get(word)! : first, word);
  } }));
  assert.equal(out.said.match(/Doubled-Words step/g)!.length, 1, out.said);
  return out;
};

test(`${OLD}, a known limit: one device splits a chapter the server then refuses, and deletes it, and the other, not having heard, had let it go too and sends its old copy again`, limit, async () => {
  for (const other of ['darlings', 'delete'] as const) await limited(OLD, oldCopy({ other }));
  await limited(OLD, oldCopy({ mine: 'redone' }));
});
/** The same words stand twice, and no limit is told of. */
const failsAlike = async (o: OldCopy, more: string[] = []) => {
  const out = await played(oldCopy(o), null);
  assert.deepEqual([out.classes, out.limits], [[...more, 'Doubled-Words'], []], out.said);
};
test(`${OLD}: with a file another program holds, or a request that is lost, in place of the server's refusal it fails`, limit, async () => {
  for (const keeps of ['lock', 'lost'] as const) await failsAlike({ keeps });
});
test(`${OLD}: and when the server refused only the whole page, for the shortened one was never on the disk`, limit, () => failsAlike({ keeps: 'both' }));
test(`${OLD}: the server has the shortened chapter: clean, and a word doubled there fails`, limit, async () => {
  for (const keeps of ['nothing', 'mended'] as const) {
    await clean(oldCopy({ keeps }), null);
    assert.deepEqual((await oldPlanted({ keeps }, 'went')).limits, []);
  }
});
test(`${OLD}: the one that split the chapter sent it to Darlings, ran it into the one above, or put it back: it fails`, limit, async () => {
  for (const o of [{ mine: 'darlings' }, { mine: 'merge' }, { back: true }] as const) await failsAlike(o);
});
test(`${OLD}: the other let nothing go, and a fault lists its copy again: it fails`, limit, () => failsAlike({ other: 'nothing', relisted: true }, ['Deleted-Chapter-Back']));
test(`${OLD}: the other had heard of the split when it let the chapter go: it fails`, limit, () => failsAlike({ heard: true }));
test(`${OLD}: the one that split the chapter had heard that the other let it go: it fails`, limit, () => failsAlike({ told: true, relisted: true }));
test(`${OLD}: the old copy goes up by a write of its file, and not by the engine's sending it again: it fails`, limit, () => failsAlike({ written: true }));
test(`${OLD} covers the words the split took from that chapter alone: one that stayed in it doubled there fails, and one of the chapter above`, limit, async () => {
  for (const which of ['stayed', 'above'] as const) assert.deepEqual((await oldPlanted({}, which)).limits, [OLD]);
});
test(`${OLD}: a word that stands three times fails, before the settle or after it`, limit, async () => {
  assert.deepEqual((await oldPlanted({}, 'went')).limits, []);
  assert.deepEqual((await oldPlanted({}, 'went', true)).limits, [OLD]);
});

test('a delete whose file stayed, for the window had put the chapter back, is none', limit, () => clean(async (run) => {
  const { A } = run.world.devices;
  const [p] = await sharedBook(run, A, 'book-a', 1);
  for (const goes of [false, true]) {
    wrote(run.gone, p, 'A', 'delete');
    const went = lettingGo(run.limits, run.gone, p, A, { copy: copyOn(A, 'book-a'), aside: false });
    const text = readText(fileOf(A, p))!;
    if (goes) rmSync(fileOf(A, p));
    went();
    if (goes) writeText(fileOf(A, p), text);
    assert.equal(run.limits.letGo.get(p)?.has('A') ?? false, goes);
  }
}, null));

test('a word lost under either limit fails, though the limit covers it', limit, async () => {
  for (const story of [undoneSplit, oldCopy]) {
    let word = '';
    const out = await played(story({ then: async (run: Run, { went }: { went: string }) => {
      word = went;
      const { A } = run.world.devices;
      assert.ok(run.limits.clashes.has(word), 'the limit covers it');
      const at = [...copyOf(A)].filter(([, bytes]) => bytes.toString('utf8').includes(word)).map(([p]) => p);
      assert.ok(at.length >= 2, 'it stands twice');
      for (const p of at) await A.sync.write([''], () => writeText(fileOf(A, p), readText(fileOf(A, p))!.replaceAll(word, '')));
      // a window that looked would put the page that loses it in Darlings, and a copy kept aside has it still
      for (const d of run.world.all) closeWindow(run, d, 'book-a');
      for (const d of run.world.all) for (const p of clashesOf(d).keys()) rmSync(path.join(d.root, '.neo-sync', 'clashes', p));
      detail(run, `${word} is taken out of every page by nobody`);
    } }), null);
    assert.deepEqual(out.classes, ['Lost-Words'], out.said);
    assert.match(out.said, new RegExp(`Lost-Words step \\d+: ${word},`));
  }
});
