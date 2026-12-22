// The composite step about the app's own store: a window renames a shelf from the library.json
// it read earlier, after another device's change of that file.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { needsMerges } from './lib/asks.ts';
import { fileOf, newRun, readText, type Run } from './lib/run.ts';
import { lostOnShelf, stepShelve } from './lib/steps-shelf.ts';

async function withRun(seed: number, body: (run: Run) => Promise<void>) {
  const run = await newRun(seed);
  try { await body(run); } finally { await run.world.close(); }
}
const limit = { timeout: 90_000 };

type Shelf = { id: string; name: string; bookIds: string[] };
const shelfOn = async (run: Run): Promise<Shelf> => (JSON.parse((await run.world.serverFiles()).get('library.json')!.toString('utf8')) as { shelves: Shelf[] }).shelves[0];
const said = (run: Run, pattern: RegExp) => pattern.exec(run.steps.join('\n'))![1];

const name = (run: Run) => said(run, /renames it (wA\d+[a-z])/);
const same = (run: Run) => readText(fileOf(run.world.devices.A, 'library.json')) === readText(fileOf(run.world.devices.B, 'library.json'));
const tallies = (run: Run) => { const { merged, stale, mergeRefused, serverMerged } = run.world.tally; return { merged, stale, mergeRefused, serverMerged }; };

test('a book another device shelved stays through a stale window renaming the shelf', { ...limit, ...needsMerges }, async () => {
  // unpulled, the two changes touch (`shelves` is one value): the server refuses and the device merges its own list
  for (const [pulled, met] of [[true, { merged: 0, stale: 0, mergeRefused: 0, serverMerged: 0 }], [false, { merged: 0, stale: 1, mergeRefused: 1, serverMerged: 0 }]] as const) {
    await withRun(5, async (run) => {
      await stepShelve(run, { d: run.world.devices.A, theirs: 'add', pulled });
      const what = `pulled ${pulled}: ${run.steps.join('\n')}`;
      const shelf = await shelfOn(run);
      assert.deepEqual(tallies(run), met, what);
      assert.equal(shelf.name, name(run), what);
      assert.ok(shelf.bookIds.includes(said(run, /B shelves (wB\d+[a-z])/)), what);
      assert.equal(shelf.bookIds.length, 2, what);
      assert.equal(run.events.shelfSteps, 1, what);
      assert.ok(same(run), what);
      assert.deepEqual(run.found.violations, [], what);
    });
  }
});

test('a rename saved over a change outside the shelves is merged by the server, and both are kept', { ...limit, ...needsMerges }, async () => {
  await withRun(5, async (run) => {
    await stepShelve(run, { d: run.world.devices.A, theirs: 'note', pulled: false });
    const what = run.steps.join('\n');
    const library = JSON.parse((await run.world.serverFiles()).get('library.json')!.toString('utf8')) as { note: string; shelves: Shelf[] };
    assert.deepEqual(tallies(run), { merged: 1, stale: 0, mergeRefused: 0, serverMerged: 1 }, what);
    assert.deepEqual([library.note, library.shelves[0].name], [said(run, /B notes (wB\d+[a-z])/), name(run)], what);
    assert.ok(same(run), what);
    assert.deepEqual(run.found.violations, [], what);
  });
});

test('two renames of one shelf leave the later one on it, the other kept aside and counted', limit, async () => {
  await withRun(5, async (run) => {
    await stepShelve(run, { d: run.world.devices.A, theirs: 'rename', pulled: true });
    const what = run.steps.join('\n');
    assert.equal((await shelfOn(run)).name, name(run), what);
    assert.deepEqual([run.found.kept.clashWithOther > 0, run.found.kept.unexplained], [true, 0], `${what} ${JSON.stringify(run.found.kept)}`);
    assert.deepEqual(run.found.violations, [], what);
  });
});

test('a rename of a shelf renamed unseen is refused and kept aside on the device', { ...limit, ...needsMerges }, async () => {
  await withRun(5, async (run) => {
    const { A } = run.world.devices;
    await stepShelve(run, { d: A, theirs: 'rename', pulled: false });
    const what = run.steps.join('\n');
    assert.deepEqual(tallies(run), { merged: 0, stale: 1, mergeRefused: 1, serverMerged: 0 }, what);
    assert.equal((await shelfOn(run)).name, said(run, /B names it (wB\d+[a-z])/), what);
    assert.ok(readText(fileOf(A, A.sync.clashes()[0].kept!))!.includes(name(run)), what);
    assert.deepEqual([run.found.kept.clashWithOther > 0, run.found.kept.unexplained, run.found.violations], [true, 0, []], what);
  });
});

test('a server copy missing the noted word, the new name or the shelved book is a violation', () => {
  const library = (note: string, shelfName: string, ...bookIds: string[]) => JSON.stringify({ note, shelves: [{ id: 'shelf-1', name: shelfName, bookIds }] });
  const noted = { theirs: 'note', token: 'wB3f', name: 'wA4q', by: 'B', step: 7 } as const;
  assert.deepEqual(lostOnShelf(library('wB3f', 'wA4q', 'wA2s'), noted), []);
  assert.deepEqual(lostOnShelf(library('', 'wA4q', 'wA2s'), noted), ['Unkept-Note step 7: wB3f, noted by B, is not in the library']);
  assert.deepEqual(lostOnShelf(library('wB3f', 'wA1s', 'wA2s'), noted), ['Unrenamed-Shelf step 7: wA4q is not the name of the shelf']);
  const added = { theirs: 'add', token: 'wB3f', name: 'wA4q', by: 'B', step: 7 } as const;
  assert.deepEqual(lostOnShelf(library('', 'wA4q', 'wA2s', 'wB3f'), added), []);
  assert.deepEqual(lostOnShelf(library('', 'wA4q', 'wA2s'), added), ['Unshelved-Book step 7: wB3f, shelved by B, is not on the shelf']);
  assert.deepEqual(lostOnShelf(undefined, added), ['Unshelved-Book step 7: wB3f, shelved by B, is not on the shelf', 'Unrenamed-Shelf step 7: wA4q is not the name of the shelf']);
  assert.deepEqual(lostOnShelf(library('', 'wA1s'), { ...added, theirs: 'rename' }), []);
});
