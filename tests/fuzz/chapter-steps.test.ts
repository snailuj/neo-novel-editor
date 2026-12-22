// The steps about chapters, put-back words, walls and locked files, each run on a fresh world:
// that it reaches the state it is there for, and leaves nothing broken where the product is right.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseBook } from './lib/books.ts';
import { lockFile } from './lib/device-disk.ts';
import type { ListTallies } from './lib/list-tallies.ts';
import { wordsIn } from './lib/oracle.ts';
import { changeOn, fileOf, newRun, readText, runTick, say, viaStore, type Run } from './lib/run.ts';
import { settle } from './lib/settle.ts';
import { stepChapter, stepList } from './lib/steps-list.ts';
import { stepWords, type WordStep } from './lib/steps-words.ts';

const limit = { timeout: 120_000 };

async function withRun(seed: number, body: (run: Run) => Promise<void>) {
  const run = await newRun(seed);
  try { await body(run); } finally { await run.world.close(); }
}
const said = (run: Run) => run.steps.join('\n');
const serverBook = async (run: Run, book: string) => parseBook((await run.world.serverFiles()).get(`${book}/book.json`)!.toString())!;

test('one device adds, moves, deletes and puts back chapters, and the list follows on the server', limit, async () => {
  await withRun(1, async (run) => {
    const { A, B } = run.world.devices;
    const step = async (d: typeof A, how: 'add' | 'move' | 'delete' | 'restore') => {
      await stepChapter(run, { d, book: 'book-a', how });
      await settle(run);
      return (await serverBook(run, 'book-a')).chapterOrder;
    };
    assert.deepEqual(await step(A, 'add'), ['cA1']);
    const two = await step(B, 'add');
    assert.deepEqual([...two].sort(), ['cA1', 'cB2'], 'an id of its own from each device');
    assert.deepEqual(await step(A, 'move'), [...two].reverse());
    const [left] = await step(A, 'delete');
    const [gone] = two.filter((id) => id !== left);
    assert.deepEqual((await serverBook(run, 'book-a')).removedChapters, [gone]);
    const words = wordsIn(run.removed.get(`book-a/chapters/${gone}.html`)!);
    assert.ok(words.length > 0 && words.every((w) => run.ledger.removed.has(w)));
    assert.deepEqual([...await step(B, 'restore')].sort(), ['cA1', 'cB2'], 'the other device can put it back');
    assert.ok(words.every((w) => !run.ledger.removed.has(w)), 'and its words are owed again');
    assert.deepEqual(run.found.violations, [], said(run));
    assert.deepEqual([run.events.chapterAdds, run.events.chapterMoves, run.events.chapterDeletes, run.events.chapterRestores], [2, 1, 1, 1]);
  });
});

test('a step on a book whose list is damaged leaves it alone', limit, async () => {
  await withRun(1, async (run) => {
    const { A } = run.world.devices;
    await changeOn(run, A, 'book-a/book.json', () => ({ name: 'break it', after: '{"id":' }));
    await stepChapter(run, { d: A, book: 'book-a' });
    await stepList(run, { d: A, book: 'book-a', kind: 'addWhileMoved' });
    await settle(run);
    assert.equal(readText(fileOf(A, 'book-a/book.json')), '{"id":');
    assert.equal(run.events.chapterAdds + run.events.addsWhileMoved, 0);
    assert.deepEqual(run.found.violations, ['Unreadable-Book step 3: book-a has no book.json that lists its chapters']);
  });
});

test('a chapter added while both devices move others is listed, whichever sends first', limit, async () => {
  for (let seed = 1; seed <= 4; seed += 1) {
    await withRun(seed, async (run) => {
      await stepList(run, { kind: 'addWhileMoved' });
      assert.equal(run.events.addsWhileMoved, 1, said(run));
      assert.deepEqual(run.found.violations, [], said(run));
      assert.ok(run.world.tally.merged + run.world.tally.stale > 0, `the two lists met: ${said(run)}`);
    });
  }
});

test('words that come back stand on the page, and typing between equal breaks loses and doubles none', limit, async () => {
  const kinds: [NonNullable<WordStep['kind']>, keyof ListTallies][] = [['afterClash', 'putBacksAfterClash'], ['retype', 'retypes'], ['amongBreaks', 'typedAmongBreaks']];
  const seen = new Set<string>();
  for (const [kind, tally] of kinds) {
    for (let seed = 1; seed <= 4; seed += 1) {
      await withRun(seed, async (run) => {
        await stepWords(run, { kind });
        assert.equal(run.events[tally], 1, said(run));
        assert.deepEqual(run.found.violations, [], said(run));
        for (const what of [/has seen the delete/, /has not seen the delete/, /new scene|add scene break|delete scene break/, /held \S+\.html/]) if (what.test(said(run))) seen.add(what.source);
      });
    }
  }
  assert.equal(seen.size, 4, `both retypes, a changed break and a held page: ${[...seen].join()}`);
});

test('a wall answers every send of one file until it is taken away, and no other', limit, async () => {
  await withRun(3, async (run) => {
    const { A } = run.world.devices;
    A.link.wall = { path: 'notes.md', answer: () => ({ status: 413, body: '<h1>too large</h1>' }) };
    say(run, 'A writes behind a wall');
    await viaStore(run, A, 'notes.md');
    for (let n = 0; n < 3; n += 1) await runTick(run, A, true);
    assert.ok(run.world.tally.walled >= 3, 'met at every tick');
    assert.deepEqual([A.sync.pending(), A.sync.clashes()], [['notes.md'], []], 'a proxy\'s page is no refusal of the server');
    assert.equal((await run.world.serverFiles()).has('notes.md'), false);
    A.link.wall = null;
    await settle(run);
    assert.deepEqual(run.found.violations, []);
    assert.equal((await run.world.serverFiles()).get('notes.md')!.toString(), readText(fileOf(A, 'notes.md')));
  });
});

test('a fault aimed at one file lets the calls about others through', limit, async () => {
  await withRun(3, async (run) => {
    const { A } = run.world.devices;
    say(run, 'A writes two files');
    await viaStore(run, A, 'notes.md');
    await viaStore(run, A, 'wiki/Harbour.html');
    A.link.fault = { kind: 'drop-before', after: 0, on: 'put', path: 'wiki/Harbour.html', cut: true };
    await runTick(run, A, true);
    assert.equal(run.world.tally.dropBefore, 1);
    assert.deepEqual(A.sync.pending(), ['wiki/Harbour.html']);
  });
});

test('a locked file takes no write until it is released, and its neighbours do', (t) => {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'neo-fuzz-lock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const swap = (name: string, text: string) => {
    fs.writeFileSync(path.join(dir, 'tmp'), text);
    fs.renameSync(path.join(dir, 'tmp'), path.join(dir, name));
  };
  const lock = lockFile(path.join(dir, 'a'), 'EBUSY');
  assert.throws(() => swap('a', 'one'), { code: 'EBUSY' });
  swap('b', 'two');
  assert.equal(lock.stopped(), 1);
  lock.release();
  swap('a', 'three');
  assert.equal(fs.readFileSync(path.join(dir, 'a'), 'utf8'), 'three');
});
