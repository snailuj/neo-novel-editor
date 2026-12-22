// The librarian steps, through each device's ops queue as the app routes them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { newRun, type Run } from './lib/run.ts';
import { rest, settle } from './lib/settle.ts';
import { expected } from './lib/world.ts';
import { markByFile, stepCrossed, stepMark, stepRace, stepReply } from './lib/steps-ops.ts';

const C1 = ['book-a', 'c1'] as const;

async function withRun(seed: number, body: (run: Run) => Promise<void>) {
  const run = await newRun(seed);
  try { await body(run); } finally { await run.world.close(); }
}

/** Every thread entry's words, mark by mark, across the server's sidecars. */
async function threads(run: Run): Promise<string[][]> {
  const files = await run.world.serverFiles();
  return [...files].filter(([p]) => /^\.neo\/book-[ab]\/chapters\/c\d\.json$/.test(p))
    .flatMap(([, bytes]) => (JSON.parse(bytes.toString()) as { marks: { thread: { body: string }[] }[] }).marks.map((m) => m.thread.map((e) => e.body)));
}

test('online, a mark goes straight to the server', async () => {
  await withRun(2, async (run) => {
    await stepMark(run, { d: run.world.devices.A, chapter: C1, fault: null });
    assert.equal(run.world.devices.A.ops.pending(), 0);
    const [token] = run.marks.marks.keys();
    assert.match(token, /^mA\d+[a-z]$/);
    assert.deepEqual(await threads(run), [[`note ${token}`]]);
    assert.equal(run.events.marksAdded, 1);
  });
});

test('offline, a mark and its reply are queued, and reach the server once each, together', async () => {
  await withRun(2, async (run) => {
    const { A } = run.world.devices;
    A.link.online = false;
    await stepMark(run, { d: A, chapter: C1, fault: null });
    await stepReply(run, { d: A, fault: null });
    assert.equal(A.ops.pending(), 2);
    assert.deepEqual(await threads(run), [], 'nothing on the server yet');
    await settle(run);
    assert.equal(A.ops.pending(), 0);
    const [mark] = run.marks.marks.keys();
    const [reply] = run.marks.replies.keys();
    assert.deepEqual(run.marks.replies.get(reply)?.meant, mark);
    assert.deepEqual(await threads(run), [[`note ${mark}`, `re ${reply}`]]);
    assert.deepEqual(run.found.violations, []);
    assert.equal(run.events.replies, 1);
  });
});

test('queued ops survive the device crashing', async () => {
  await withRun(2, async (run) => {
    const { A } = run.world.devices;
    A.link.online = false;
    await stepMark(run, { d: A, chapter: C1, fault: null });
    run.world.restartDevice(A);
    assert.equal(A.ops.pending(), 1);
    await settle(run);
    assert.equal((await threads(run)).length, 1);
    assert.deepEqual(run.found.violations, []);
  });
});

test('a lost answer to an online add is counted and the fault does not outlive the step', async () => {
  await withRun(2, async (run) => {
    const { A } = run.world.devices;
    await stepMark(run, { d: A, chapter: C1, fault: { kind: 'slow', after: 0, on: 'op' } });
    assert.equal(run.world.tally.slow, 1);
    assert.equal(A.link.fault, null);
    assert.equal(A.ops.pending(), 1, 'run here and queued, to be sent again');
    // offline, no call is made, so the fault never strikes: it must not strike a later step
    A.link.online = false;
    await stepMark(run, { d: A, chapter: C1, fault: { kind: 'drop-after', after: 0, on: 'op' } });
    assert.equal(A.link.fault, null);
  });
});

test('the crossed step: an offline mark and reply, while the other device adds to the same chapter', async () => {
  await withRun(2, async (run) => {
    await stepCrossed(run);
    assert.equal(run.marks.marks.size, 2);
    assert.equal(run.marks.replies.size, 1);
    const makers = [...run.marks.marks.keys()].map((t) => t[1]).sort();
    assert.deepEqual(makers, ['A', 'B']);
    const [reply] = run.marks.replies.values();
    const [reply_] = run.marks.replies.keys();
    assert.equal(reply.meant[1], reply_[1], 'the reply is to the replier\'s own mark');
    assert.equal(reply.path, run.marks.marks.get(reply.meant));
    assert.equal(new Set(run.marks.marks.values()).size, 1, 'one chapter');
    for (const d of Object.values(run.world.devices)) assert.equal(d.ops.pending(), 0);
    assert.equal((await threads(run)).length, 2);
    // the replier's ops were queued: the queue learned the server's id for the mark made offline
    const replier = run.world.devices[reply_[1] as 'A' | 'B'];
    const queue = fs.readFileSync(path.join(replier.root, '.neo-sync', 'ops.jsonl'), 'utf8');
    assert.match(queue, /"ids":\{"m-/, queue);
  });
});

test('what the ops queue says in the ordinary course is not a problem; anything else is', () => {
  assert.ok(expected('sync ops', 'marks.add ran here only: notes.md had unsent edits from before it, so it goes up as files'));
  assert.ok(expected('sync ops', 'marks.reply queued at 2027-01-02T03:04:05.006Z was refused by the server (404 not_found); what it wrote here is kept under .neo-sync/clashes/'));
  assert.ok(expected('sync clash', 'stale notes.md'));
  assert.ok(!expected('sync ops', 'dropped an unreadable line of ops.jsonl'));
  assert.ok(!expected('sync push', 'marks.add ran here only: x'));
});

test('an op is held between its read and its write while another device sends the sidecar', async () => {
  await withRun(2, async (run) => {
    const { A } = run.world.devices;
    let during: string[] = [];
    await stepRace(run, { d: A, chapter: C1, probe: async () => { during = (await threads(run)).flat(); } });
    assert.equal(run.events.opRaces, 1, run.steps.join('\n'));
    const [mine, theirs] = run.marks.marks.keys();
    assert.deepEqual([mine[1], theirs[1]], ['A', 'B']);
    assert.deepEqual(during, [`note ${theirs}`], 'the other send has landed, and the held op has not yet written');
    assert.ok((await threads(run)).flat().includes(`note ${mine}`), 'released, the op writes');
    assert.equal(run.world.devices.A.ops.pending(), 0);
  });
});

test('with no hold, the same two writes one after the other both stand', async () => {
  await withRun(2, async (run) => {
    const { A, B } = run.world.devices;
    await stepMark(run, { d: A, chapter: C1, fault: null });
    await rest(run);
    await markByFile(run, B, C1);
    await B.sync.tick();
    assert.equal((await threads(run)).length, 2);
    // the sidecar written by hand reads as the schema says, or this mark would be refused
    await rest(run);
    await stepMark(run, { d: A, chapter: C1, fault: null });
    assert.equal(run.events.opsRefused, 0, run.steps.join('\n'));
    assert.equal((await threads(run)).length, 3);
  });
});

test('a reply the device crashed on is owed only when the server took it', async () => {
  await withRun(2, async (run) => {
    const { A } = run.world.devices;
    const lost = { kind: 'crash-after', after: 0, on: 'op' } as const;
    // the server has no such mark yet, so it refuses the reply, and the crash keeps A from hearing it
    const unsent = await markByFile(run, A, C1);
    await stepReply(run, { d: A, fault: { ...lost }, to: unsent });
    assert.equal(run.world.tally.crashAfter, 1);
    assert.equal(run.marks.replies.size, 0, run.steps.join('\n'));
    assert.equal(run.events.opsRefused, 1);
    await settle(run);
    assert.deepEqual(run.found.violations, []);
    await stepReply(run, { d: A, fault: { ...lost }, to: unsent });
    assert.equal(run.world.tally.crashAfter, 2);
    assert.equal(run.marks.replies.size, 1, 'taken by the server, so owed');
    await settle(run);
    assert.deepEqual(run.found.violations, []);
  });
});
