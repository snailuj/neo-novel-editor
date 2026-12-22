// Chapters and the list that names them: every write a history makes keeps the two together,
// in the order the app writes them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { listed, parseBook, startingBooks } from './lib/books.ts';
import { edit } from './lib/content.ts';
import { listFaults, note } from './lib/oracle.ts';
import { rng } from './lib/rng.ts';
import { applyEdit, changeOn, fileOf, newRun, readText, type Run } from './lib/run.ts';
import { rest, settle } from './lib/settle.ts';
import { stepOrigin, stepSync } from './lib/steps-git.ts';
import type { Device } from './lib/world.ts';

async function withRun(seed: number, body: (run: Run) => Promise<void>) {
  const run = await newRun(seed);
  try { await body(run); } finally { await run.world.close(); }
}

const LIST = 'book-a/book.json';
const C1 = 'book-a/chapters/c1.html';
const listOn = (d: Device) => parseBook(readText(fileOf(d, LIST)))!;
/** The changes a device journalled from line `from` on, in order. */
const journalled = (d: Device, from = 0) => fs.readFileSync(path.join(d.root, '.neo-sync', 'journal.jsonl'), 'utf8').trim().split('\n').slice(from)
  .map((l) => JSON.parse(l) as { op?: string; path?: string }).filter((l) => l.op).map((l) => `${l.op} ${l.path}`);

test('each device starts with the library\'s books, and with nothing to send', async () => {
  await withRun(1, async (run) => {
    for (const d of Object.values(run.world.devices)) {
      assert.deepEqual(listOn(d), { id: 'book-a', title: 'Book A', chapterOrder: [] });
      assert.deepEqual(d.sync.pending(), []);
    }
    assert.deepEqual([...(await run.world.serverFiles()).keys()].sort(), Object.keys(startingBooks()));
  });
});

test('a new chapter\'s page is saved before the list names it, and a deleted one leaves the list before its file goes', async () => {
  await withRun(1, async (run) => {
    const { A } = run.world.devices;
    const lines = () => fs.readFileSync(path.join(A.root, '.neo-sync', 'journal.jsonl'), 'utf8').trim().split('\n').length;
    let from = lines();
    await changeOn(run, A, C1, () => ({ name: 'create', after: '<p>wA1q</p>' }));
    assert.deepEqual(journalled(A, from), [`put ${C1}`, `put ${LIST}`]);
    assert.deepEqual(listOn(A).chapterOrder, ['c1']);
    from = lines();
    await changeOn(run, A, C1, () => ({ name: 'type', after: '<p>wA1q wA2r</p>' }));
    assert.deepEqual(journalled(A, from), [`put ${C1}`], 'an edit leaves the list alone');
    from = lines();
    await changeOn(run, A, C1, () => ({ name: 'delete file', after: null }));
    assert.deepEqual(journalled(A, from), [`put ${LIST}`, `delete ${C1}`]);
    assert.deepEqual([listOn(A).chapterOrder, listOn(A).removedChapters], [[], ['c1']]);
    assert.equal(run.removed.get(C1), '<p>wA1q wA2r</p>');
    await changeOn(run, A, C1, () => ({ name: 'put back', after: run.removed.get(C1)!, back: true }));
    assert.deepEqual(listOn(A), { id: 'book-a', title: 'Book A', chapterOrder: ['c1'] }, 'and off the list of removed ones');
    await settle(run);
    assert.deepEqual(run.found.violations, []);
  });
});

test('a chapter put back while its file is still there is listed again', async () => {
  await withRun(1, async (run) => {
    const { A } = run.world.devices;
    await changeOn(run, A, C1, () => ({ name: 'create', after: '<p>wA1q</p>' }));
    await changeOn(run, A, LIST, (before) => ({ name: 'as another device left it', after: JSON.stringify({ ...JSON.parse(before!) as object, chapterOrder: [], removedChapters: ['c1'] }) }));
    await changeOn(run, A, C1, (before) => ({ name: 'put back', after: before, back: true }));
    assert.deepEqual([listOn(A).chapterOrder, listOn(A).removedChapters], [['c1'], undefined]);
  });
});

test('a write from outside NEO and the other writer\'s commit keep the list too', async () => {
  await withRun(4, async (run) => {
    const { A } = run.world.devices;
    run.steps.push('x');
    applyEdit(run, A, C1);
    assert.deepEqual(listOn(A).chapterOrder, ['c1']);
    await stepOrigin(run, 'book-b/chapters/c1.html');
    await stepSync(run);
    await settle(run);
    const server = await run.world.serverFiles();
    assert.ok(server.has('book-b/chapters/c1.html'), 'the commit reached the server');
    assert.deepEqual(parseBook(server.get('book-b/book.json')!.toString())!.chapterOrder, ['c1']);
    assert.deepEqual(run.found.violations, []);
  });
});

test('a chapter with no file shows at the settle', async () => {
  await withRun(1, async (run) => {
    const { A } = run.world.devices;
    await changeOn(run, A, C1, () => ({ name: 'create', after: '<p>wA1q</p>' }));
    note(run.ledger, C1, '<p>wA1q</p>', null, 'A');
    fs.rmSync(fileOf(A, C1));
    await settle(run);
    assert.deepEqual(run.found.violations, ['Missing-Chapter step 1: c1 of book-a is listed and has no file']);
  });
});

test('a chapter whose list lost it is listed again, but only once the devices have waited', async () => {
  await withRun(1, async (run) => {
    const { A } = run.world.devices;
    await changeOn(run, A, C1, () => ({ name: 'create', after: '<p>wA1q</p>' }));
    fs.writeFileSync(fileOf(A, LIST), Object.values(startingBooks())[0]);
    await rest(run);
    assert.deepEqual(listFaults(await run.world.serverFiles()).map((f) => f.name), ['Unlisted-Chapter']);
    await settle(run);
    assert.deepEqual(run.found.violations, []);
    assert.deepEqual(listOn(A).chapterOrder, ['c1']);
  });
});

test('no random edit takes a book.json away or changes its list', () => {
  const random = rng(7);
  let n = 0;
  let text = JSON.stringify({ id: 'book-a', title: 'A', chapterOrder: ['c1'] });
  let words = 0;
  for (; n < 400; n += 1) {
    const { after } = edit(random, LIST, text, () => `wA${++words}q`);
    assert.ok(after !== null);
    assert.deepEqual(parseBook(after)?.chapterOrder, ['c1']);
    text = after;
  }
  assert.ok(words > 100);
});

test('a chapter goes in where asked, once', () => {
  const book = { id: 'b', chapterOrder: ['c1', 'c2'], removedChapters: ['c3', 'c4'] };
  assert.deepEqual(listed(book, 'c3', 0), { id: 'b', chapterOrder: ['c3', 'c1', 'c2'], removedChapters: ['c4'] });
  assert.deepEqual(listed(book, 'c3', 0.5).chapterOrder, ['c1', 'c3', 'c2']);
  assert.deepEqual(listed(book, 'c1').chapterOrder, ['c1', 'c2']);
});
