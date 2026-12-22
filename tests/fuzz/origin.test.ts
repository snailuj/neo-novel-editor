// The server's remote: another writer's commits there, the sync that brings them in, and a
// rebase stuck in the server's clone until a person aborts it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { classify, newLedger, note } from './lib/oracle.ts';
import { change, createFile, detail, newRun, type Run } from './lib/run.ts';
import { settle } from './lib/settle.ts';
import { addChapter, sharedBook } from './lib/steps-list.ts';
import { endStuck, stepOrigin, stepStuck, stepSync } from './lib/steps-git.ts';

async function withRun(seed: number, body: (run: Run) => Promise<void>) {
  const run = await newRun(seed);
  try { await body(run); } finally { await run.world.close(); }
}

const WORD = /w[ABO]\d+[a-z]/g;
const words = (files: Map<string, Buffer>) => new Set([...files.values()].flatMap((b) => b.toString('utf8').match(WORD) ?? []));
const owedTo = (run: Run, who: string) => [...run.ledger.written.keys()].filter((w) => w.startsWith(`w${who}`));
const failures = (run: Run) => [...run.world.tally.realOffline, ...run.world.problems, ...run.found.violations];

test('the other writer\'s commit reaches the server on a sync, and then the devices', async () => {
  await withRun(4, async (run) => {
    await stepOrigin(run, 'notes.md');
    const theirs = owedTo(run, 'O');
    assert.ok(theirs.length > 0, 'O wrote words that are owed');
    assert.ok(words(run.world.origin.files()).has(theirs[0]), 'pushed');
    assert.ok(!words(await run.world.serverFiles()).has(theirs[0]), 'not on the server before it syncs');
    await stepSync(run);
    assert.ok(words(await run.world.serverFiles()).has(theirs[0]), run.steps.join('\n'));
    await settle(run);
    assert.deepEqual(failures(run), []);
    assert.equal(run.found.counts?.keptInOrigin, 0);
    assert.deepEqual([run.events.originCommits, run.events.syncs >= 1], [1, true]);
  });
});

test('a word of the other writer that only the remote holds is kept there, a device\'s is lost', () => {
  const ledger = newLedger();
  note(ledger, 'notes.md', null, 'wO1b wA2c');
  const origin = new Map([['notes.md', Buffer.from('wO1b wA2c')]]);
  const verdict = classify(ledger, new Map(), [], origin);
  assert.equal(verdict.counts.keptInOrigin, 1);
  assert.deepEqual(verdict.lost, [{ token: 'wA2c', path: 'notes.md' }]);
  assert.deepEqual(classify(ledger, new Map(), []).lost.map((l) => l.token), ['wO1b', 'wA2c']);
});

test('a device\'s word the other writer copied is kept in the remote, not lost, once the device takes its own out', () => {
  const after = (who: string, origin: string) => {
    const ledger = newLedger();
    note(ledger, 'notes.md', null, 'wA1b', 'A');
    note(ledger, 'notes.md', 'wA1b', 'wA1b wA1b', who);
    note(ledger, 'notes.md', 'wA1b', '', 'A');
    const { counts, lost } = classify(ledger, new Map([['notes.md', Buffer.from('')]]), [], new Map([['notes.md', Buffer.from(origin)]]));
    return [counts.keptInOrigin, lost.length];
  };
  assert.deepEqual(after('O', 'wA1b wA1b'), [1, 0]);
  assert.deepEqual(after('B', 'wA1b wA1b'), [0, 1], 'a device\'s copy is owed on the server');
  assert.deepEqual(after('O', ''), [0, 1], 'nor is it in the remote');
});

test('a chapter the other writer deleted stands while the server cannot merge that, and is gone once it has', async () => {
  for (const conflict of [true, false]) {
    await withRun(4, async (run) => {
      const { A } = run.world.devices;
      run.steps.push('1. both have a book');
      const [p] = await sharedBook(run, A, 'book-a', 2);
      await settle(run);
      const library = run.world.origin.pull();
      detail(run, change(run, path.join(library, ...p.split('/')), p, 'O', () => ({ name: 'delete file', after: null })));
      assert.ok(run.world.origin.push());
      if (conflict) await addChapter(run, A, 'book-a');
      await settle(run);
      assert.equal(run.world.syncStatus().state, conflict ? 'conflict' : 'ok', run.steps.join('\n'));
      assert.equal((await run.world.serverFiles()).has(p), conflict);
      assert.deepEqual(failures(run), []);
    });
  }
});

for (const mode of ['abort-fails', 'by-hand'] as const) {
  test(`a rebase stuck (${mode}) holds reads until a person aborts it, and devices write meanwhile`, async () => {
    await withRun(4, async (run) => {
      await createFile(run, run.world.devices.A, 'notes.md');
      await settle(run);
      await stepStuck(run, { mode, path: 'notes.md' });
      assert.equal(run.world.stuck, mode, run.steps.join('\n'));
      assert.equal(run.world.syncStatus().state, 'rebase_in_progress');
      await assert.rejects(run.world.serverFiles().then((f) => { if (!f.has('notes.md')) throw new Error('not read'); }));
      assert.ok(run.events.stuckWrites > 0);
      assert.equal(run.events.stuck, 1);
      assert.deepEqual([...run.world.tally.realOffline, ...run.world.problems], [], 'what a stuck server refuses is expected');
      await endStuck(run);
      assert.equal(run.world.stuck, null);
      assert.notEqual(run.world.syncStatus().state, 'rebase_in_progress');
      assert.ok((await run.world.serverFiles()).has('notes.md'), 'reads are served again');
      await settle(run);
      // the server's version stays after the conflict, so O's words are only in the remote
      assert.ok((run.found.counts?.keptInOrigin ?? 0) > 0, JSON.stringify(run.found.counts));
      assert.deepEqual([...run.world.tally.realOffline, ...run.world.problems], []);
    });
  });
}

test('a settle ends a stuck rebase first', async () => {
  await withRun(4, async (run) => {
    await createFile(run, run.world.devices.A, 'notes.md');
    await stepStuck(run, { mode: 'abort-fails', path: 'notes.md' });
    await settle(run);
    assert.equal(run.world.stuck, null);
    assert.match(run.steps.join('\n'), /a person aborts the stuck rebase/);
  });
});

test('a write made while stuck waits on the device, and arrives once the person has aborted', async () => {
  await withRun(4, async (run) => {
    const { A } = run.world.devices;
    await createFile(run, A, 'notes.md');
    await settle(run);
    await A.sync.write([''], () => fs.writeFileSync(path.join(A.root, 'notes.md'), 'wA901b\n'));
    await A.sync.tick();
    await run.world.idle();
    // a later commit of the server only: the stopped rebase has checked out the remote, which lacks it
    await createFile(run, A, 'library.json');
    await A.sync.tick();
    await run.world.idle();
    const theirs = run.world.origin.pull();
    fs.writeFileSync(path.join(theirs, 'notes.md'), 'wO902c\n');
    run.world.origin.push();
    await run.world.stick('abort-fails');
    assert.equal(run.world.stuck, 'abort-fails');
    await A.sync.write([''], () => fs.writeFileSync(path.join(A.root, 'library.json'), '{\n  "title": "wA903d"\n}\n'));
    await A.sync.tick();
    assert.deepEqual(A.sync.pending(), ['library.json']);
    await endStuck(run);
    assert.equal(run.world.stuck, null);
    assert.doesNotMatch(run.steps.at(-1)!, /moved aside/, 'the server took nothing the abort could meet');
    await settle(run);
    assert.match((await run.world.serverFiles()).get('library.json')!.toString('utf8'), /wA903d/);
  });
});

test('a file the server lists but cannot serve is a divergence, not a crash', async () => {
  await withRun(4, async (run) => {
    await createFile(run, run.world.devices.A, 'notes.md');
    await settle(run);
    assert.deepEqual(run.found.violations, []);
    fs.rmSync(path.join(run.world.repo, 'library', 'notes.md'));
    await settle(run);
    assert.ok(run.found.violations.some((v) => /^Diverged step \d+: the server lists notes\.md and cannot serve it$/.test(v)), run.found.violations.join('\n'));
  });
});
