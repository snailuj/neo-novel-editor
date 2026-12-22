// The composite step about the app's own store: a window renames a shelf from the library.json
// it read earlier, after another device's change of that file.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileOf, newRun, readText, type Run } from './lib/run.ts';
import { stepShelve } from './lib/steps-shelf.ts';

async function withRun(seed: number, body: (run: Run) => Promise<void>) {
  const run = await newRun(seed);
  try { await body(run); } finally { await run.world.close(); }
}
const limit = { timeout: 90_000 };

type Shelf = { id: string; name: string; bookIds: string[] };
const shelfOn = async (run: Run): Promise<Shelf> => (JSON.parse((await run.world.serverFiles()).get('library.json')!.toString('utf8')) as { shelves: Shelf[] }).shelves[0];
const said = (run: Run, pattern: RegExp) => pattern.exec(run.steps.join('\n'))![1];

test('a book another device shelved stays through a stale window renaming the shelf', limit, async () => {
  for (const pulled of [true, false]) {
    await withRun(5, async (run) => {
      await stepShelve(run, { d: run.world.devices.A, theirs: 'add', pulled });
      const what = `pulled ${pulled}: ${run.steps.join('\n')}`;
      const shelf = await shelfOn(run);
      const name = said(run, /renames it (wA\d+[a-z])/);
      // unpulled, the two changes meet in the server's merge, which takes `shelves` whole:
      // its copy stays and the rename is kept in the sync report
      if (pulled) assert.equal(shelf.name, name, what);
      else assert.ok((await run.world.serverFiles()).get('.neo/sync-report.json')!.toString('utf8').includes(name), what);
      assert.ok(shelf.bookIds.includes(said(run, /B shelves (wB\d+[a-z])/)), what);
      assert.equal(shelf.bookIds.length, 2, what);
      assert.equal(run.events.shelfSteps, 1, what);
      assert.equal(readText(fileOf(run.world.devices.A, 'library.json')), readText(fileOf(run.world.devices.B, 'library.json')), what);
      assert.deepEqual(run.found.violations, [], what);
    });
  }
});

test('two renames of one shelf leave the later one on it, the other kept aside and counted', limit, async () => {
  await withRun(5, async (run) => {
    await stepShelve(run, { d: run.world.devices.A, theirs: 'rename', pulled: true });
    const what = run.steps.join('\n');
    assert.equal((await shelfOn(run)).name, said(run, /renames it (wA\d+[a-z])/), what);
    assert.deepEqual([run.found.kept.clashWithOther > 0, run.found.kept.unexplained], [true, 0], `${what} ${JSON.stringify(run.found.kept)}`);
    assert.deepEqual(run.found.violations, [], what);
  });
});
