// The composite step about a proxy's refusals: a write lands, its reply is lost, and the next
// tries are refused by something between device and server before one gets through.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newRun, fileOf, readText, type Run } from './lib/run.ts';
import { stepRefused } from './lib/steps-proxy.ts';

async function withRun(seed: number, body: (run: Run) => Promise<void>) {
  const run = await newRun(seed);
  try { await body(run); } finally { await run.world.close(); }
}

const C1 = '.neo/book-a/chapters/c1.json';
const bodies = async (run: Run) => {
  const bytes = (await run.world.serverFiles()).get(C1);
  return bytes ? (JSON.parse(bytes.toString()) as { marks: { thread: { body: string }[] }[] }).marks.map((m) => m.thread.map((e) => e.body)) : [];
};

test('an op applied and then refused by a proxy is sent until it goes through, and lands once', async () => {
  for (const status of [401, 403, 408, 429] as const) {
    await withRun(3, async (run) => {
      await stepRefused(run, { kind: 'op', d: run.world.devices.A, chapter: ['book-a', 'c1'], status, tries: 3 });
      assert.deepEqual(run.found.violations, [], String(status));
      assert.deepEqual([run.world.tally.dropAfter, run.world.tally.proxied], [1, 3], String(status));
      const [token] = run.marks.marks.keys();
      assert.deepEqual(await bodies(run), [[`note ${token}`]]);
      assert.equal(run.world.devices.A.ops.pending(), 0);
    });
  }
});

test('a put applied and then refused by a proxy is sent until it goes through', async () => {
  await withRun(3, async (run) => {
    const { A } = run.world.devices;
    await stepRefused(run, { kind: 'put', d: A, path: 'wiki/Harbour.html', status: 429, tries: 2 });
    assert.deepEqual(run.found.violations, []);
    assert.deepEqual([run.world.tally.dropAfter, run.world.tally.proxied], [1, 2]);
    const server = (await run.world.serverFiles()).get('wiki/Harbour.html')!.toString();
    assert.equal(server, readText(fileOf(A, 'wiki/Harbour.html')));
    assert.deepEqual(A.sync.pending(), []);
    assert.deepEqual(A.sync.clashes(), []);
  });
});

test('a delete applied and then refused by a proxy stays deleted', async () => {
  await withRun(3, async (run) => {
    const { A } = run.world.devices;
    await stepRefused(run, { kind: 'remove', d: A, path: 'notes.md', status: 403, tries: 2 });
    assert.deepEqual(run.found.violations, []);
    assert.deepEqual([run.world.tally.dropAfter, run.world.tally.proxied], [1, 2]);
    assert.equal((await run.world.serverFiles()).has('notes.md'), false);
    assert.deepEqual(A.sync.clashes(), [], 'a refusal from between is waited out, never filed');
    assert.deepEqual(A.sync.pending(), []);
  });
});
