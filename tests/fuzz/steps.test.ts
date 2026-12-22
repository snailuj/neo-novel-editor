// The composite steps, each run once on a fresh world: that it reaches the state it is there
// to reach. Whether words are lost there is the runner's to say.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createFile, newRun, say, viaStore } from './lib/run.ts';
import { stepInterleave } from './lib/actions.ts';
import { stepClash, stepOutside } from './lib/steps-sync.ts';
import { markByFile } from './lib/steps-ops.ts';
import { settle } from './lib/settle.ts';


async function withRun(seed: number, body: (run: Awaited<ReturnType<typeof newRun>>) => Promise<void>) {
  const run = await newRun(seed);
  try { await body(run); } finally { await run.world.close(); }
}

const stale = (run: Awaited<ReturnType<typeof newRun>>) => run.world.tally.merged + run.world.tally.stale;
const wroteBy = (run: Awaited<ReturnType<typeof newRun>>, device: 'A' | 'B') => [...run.ledger.written.keys()].filter((w) => w.startsWith(`w${device}`)).length;

test('a clash step has both devices change one unit offline, so one send reaches the server stale', async () => {
  for (const path of ['wiki/Harbour.html', 'notes.md', 'library.json']) {
    await withRun(3, async (run) => {
      await createFile(run, run.world.devices.A, path);
      await settle(run);
      assert.equal(stale(run), 0, 'a clean settle sends nothing stale');
      const before = [wroteBy(run, 'A'), wroteBy(run, 'B')];
      await stepClash(run, path, ['append', 'append']);
      assert.ok(stale(run) >= 1, `${path}: ${run.steps.join('\n')}`);
      assert.ok(wroteBy(run, 'A') > before[0] && wroteBy(run, 'B') > before[1], `${path}: both devices wrote`);
      const line = run.steps.find((s) => s.includes('same-block clash'))!;
      const units = [...line.matchAll(/(?:A|B): (append to .*?)(?= \+|[,\]])/g)].map((m) => m[1]);
      assert.equal(units.length, 2, line);
      assert.equal(units[0], units[1], `${path}: the same unit on both`);
      assert.match(run.steps.at(-1)!, / settle$/);
      assert.equal(run.events.clashSteps, 1);
    });
  }
});

const read = (file: string) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };

test('an outside write lands on disk during a held put, unseen by the store, and is owed', async () => {
  for (const phase of ['before', 'after'] as const) {
    await withRun(5, async (run) => {
      await createFile(run, run.world.devices.A, 'notes.md');
      await settle(run);
      const probed: { root: string; file: string; journal: string; owed: number }[] = [];
      const probe = ({ root }: { root: string }) => probed.push({
        root, file: read(path.join(root, 'notes.md')), journal: read(path.join(root, '.neo-sync', 'journal.jsonl')), owed: run.ledger.written.size,
      });
      await stepOutside(run, { path: 'notes.md', phase, otherFirst: false, probe });
      const line = run.steps.find((s) => s.includes('from outside NEO'))!;
      assert.match(line, /\[held notes\.md\]/, run.steps.join('\n'));
      const [before, after] = probed;
      assert.notEqual(after.file, before.file, 'the file changed during the send');
      assert.equal(after.journal, before.journal, 'and the store was not told');
      assert.ok(after.owed > before.owed, 'its new words are owed');
      assert.equal(run.events.outsideWrites, 1);
      assert.match(run.steps.at(-1)!, / settle$/);
      // nothing else changed the file on the server, so nothing may be lost here
      assert.deepEqual(run.found.violations, []);
    });
  }
});

test('with a change sent first by the other device, the held send is stale', async () => {
  await withRun(5, async (run) => {
    await createFile(run, run.world.devices.A, 'notes.md');
    await settle(run);
    await stepOutside(run, { path: 'notes.md', phase: 'after', otherFirst: true });
    assert.ok(stale(run) >= 1, run.steps.join('\n'));
  });
});

test('a write\'s step names the words it wrote, so a lost word leads back to its step', async () => {
  await withRun(3, async (run) => {
    await createFile(run, run.world.devices.A, 'notes.md');
    await createFile(run, run.world.devices.A, 'wiki/Harbour.html');
    for (const [line, path] of [[run.steps[0], 'notes.md'], [run.steps[1], 'wiki/Harbour.html']]) {
      const written = [...run.ledger.written].filter(([, p]) => p === path).map(([word]) => word);
      assert.ok(written.length >= 2, `${path}: more than one word, so a list that stops at the first shows`);
      assert.deepEqual(line.match(/w[ABO]\d+[a-z]/g), written, line);
    }
    // later edits of a file that has words already: only the new ones are named
    for (let n = 0; n < 8; n += 1) {
      const known = run.ledger.written.size;
      say(run, 'A edits notes.md');
      await viaStore(run, run.world.devices.A, 'notes.md');
      const added = [...run.ledger.written.keys()].slice(known);
      assert.deepEqual(run.steps.at(-1)!.match(/w[ABO]\d+[a-z]/g) ?? [], added, run.steps.at(-1));
    }
  });
});

test('a write meanwhile leaves a marks sidecar to the marks store', async () => {
  await withRun(3, async (run) => {
    const { A, B } = run.world.devices;
    for (let n = 0; n < 8; n += 1) {
      for (const d of [A, B]) {
        d.link.online = false;
        await markByFile(run, d, ['book-a', 'c1']);
      }
      await stepInterleave(run);
      for (const d of [A, B]) {
        const sidecar = JSON.parse(read(path.join(d.root, '.neo', 'book-a', 'chapters', 'c1.json')));
        assert.deepEqual(Object.keys(sidecar), ['version', 'marks'], run.steps.join('\n'));
      }
    }
    assert.ok(run.steps.some((s) => s.includes('held .neo/book-a/chapters/c1.json')), 'a sidecar was the held send');
  });
});
