// The composite steps about a write from outside NEO while a librarian op is on its way, and an
// op the server runs again after it died.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileOf, newRun, readText, type Run } from './lib/run.ts';
import { settle } from './lib/settle.ts';
import { stepRace } from './lib/steps-ops.ts';
import { stepOpOutside, type OpOutside } from './lib/steps-outside.ts';

async function withRun(seed: number, body: (run: Run) => Promise<void>) {
  const run = await newRun(seed);
  try { await body(run); } finally { await run.world.close(); }
}

const SIDECAR = '.neo/book-a/chapters/c1.json';
const read = (root: string, file: string) => { try { return fs.readFileSync(path.join(root, ...file.split('/')), 'utf8'); } catch { return ''; } };
const limit = { timeout: 90_000 };

test('an outside write of the sidecar lands while the op is held, unseen by the store, and is owed', limit, async () => {
  for (const o of [{ queued: false, on: 'op' }, { queued: true, on: 'op' }, { queued: true, on: 'get' }] as const) {
    for (const phase of ['before', 'after'] as const) {
      await withRun(2, async (run) => {
        const probed: { file: string; journal: string; marks: number; pending: number }[] = [];
        const probe: OpOutside['probe'] = (d) => probed.push({
          file: read(d.root, SIDECAR), journal: read(d.root, '.neo-sync/journal.jsonl'), marks: run.marks.marks.size, pending: d.ops.pending(),
        });
        await stepOpOutside(run, { d: run.world.devices.A, chapter: ['book-a', 'c1'], ...o, phase, target: 'sidecar', probe });
        const what = `${o.queued ? 'queued' : 'direct'} ${o.on} ${phase}`;
        assert.equal(run.events.opOutsides, 1, `${what}: ${run.steps.join('\n')}`);
        assert.match(run.steps.join('\n'), new RegExp(`\\[held ${o.on === 'op' ? 'marks\\.add' : SIDECAR.replace(/\./g, '\\.')}\\]`), what);
        const [before, after] = probed;
        assert.notEqual(after.file, before.file, `${what}: the file changed during the hold`);
        assert.equal(after.journal, before.journal, `${what}: and the store was not told`);
        assert.equal(after.marks, before.marks + 1, `${what}: the outside mark is owed`);
        assert.equal(before.pending, o.queued ? 1 : 0, `${what}: the op came from the queue or not`);
        assert.deepEqual(run.found.violations, [], `${what}: ${run.steps.join('\n')}`);
      });
    }
  }
});

test('an outside write of another file while the op is held is sent on afterwards', limit, async () => {
  await withRun(4, async (run) => {
    const { A } = run.world.devices;
    await stepOpOutside(run, { d: A, chapter: ['book-a', 'c1'], queued: true, on: 'op', phase: 'after', target: 'other', path: 'notes.md' });
    assert.equal(run.events.opOutsides, 1);
    assert.deepEqual(run.found.violations, []);
    assert.equal((await run.world.serverFiles()).get('notes.md')!.toString(), readText(fileOf(A, 'notes.md')));
    assert.ok([...run.ledger.written.values()].includes('notes.md'));
  });
});

// the op reads the sidecar, the other device's send lands, and the op's first write is stale
test('an op run again after a stale write, then lost to a server crash at any step, marks once', limit, async () => {
  const struck: string[] = [];
  for (const [seed, after, queued] of [[2, 0, false], [2, 1, false], [2, 4, false], [2, 6, false], [2, 1, true], [2, 4, true]] as const) {
    await withRun(seed, async (run) => {
      const { A } = run.world.devices;
      await stepRace(run, { d: A, chapter: ['book-a', 'c1'], queued, die: after });
      await settle(run);
      const what = `${after} ${queued ? 'queued' : 'direct'}: ${run.steps.join('\n')}`;
      assert.equal(run.events.opRaces, 1, what);
      assert.equal(run.steps.join().includes('sending its queue'), queued, what);
      assert.equal(run.events.serverDeaths, 1, what);
      assert.deepEqual(run.found.violations, [], what);
      assert.deepEqual([run.world.problems, run.world.tally.realOffline, A.ops.pending()], [[], [], 0], what);
      assert.equal(run.marks.marks.size, 2, what);
      struck.push(...run.world.struck());
    });
  }
  assert.ok(struck.some((s) => s.endsWith('side file')), struck.join());
  assert.ok(struck.includes('die rename state.json'), struck.join());
});
