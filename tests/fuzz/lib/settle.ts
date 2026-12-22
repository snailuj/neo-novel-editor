// A settle point: both devices online and ticking until nothing moves, then the oracle.
import { createHash } from 'node:crypto';
import path from 'node:path';
import { classifyMarks, markViolations } from './marks.ts';
import { classify, divergences, type Files } from './oracle.ts';
import { say, type Run } from './run.ts';
import { wordViolations } from './violations.ts';
import { readFiles, type Device } from './world.ts';

const ROUNDS = 8;

const copyOf = (d: Device): Files => readFiles(d.root, ['.neo-sync']);
const clashesOf = (d: Device): Files => readFiles(path.join(d.root, '.neo-sync', 'clashes'));

/** Everything a round could move: both copies and the server's seq. */
function fingerprint(run: Run): string {
  const hash = createHash('sha1').update(String(run.world.serverSeq()));
  for (const d of Object.values(run.world.devices)) {
    for (const [p, bytes] of [...copyOf(d)].sort(([a], [b]) => (a < b ? -1 : 1))) hash.update(`\0${d.name}\0${p}\0${bytes.byteLength}\0`).update(bytes);
  }
  return hash.digest('hex');
}

/** Ticks A and B in turn, both online; false when eight rounds do not bring them to rest. */
export async function rest(run: Run): Promise<boolean> {
  const { A, B } = run.world.devices;
  A.link.online = true;
  B.link.online = true;
  for (let before = fingerprint(run), round = 0; round < ROUNDS; round += 1) {
    await A.sync.tick();
    await B.sync.tick();
    const after = fingerprint(run);
    if (after === before && [A, B].every((d) => d.sync.pending().length === 0 && d.ops.pending() === 0)) return true;
    before = after;
  }
  return false;
}

async function check(run: Run): Promise<void> {
  const { A, B } = run.world.devices;
  const { found } = run;
  const step = run.steps.length;
  const server = await run.world.serverFiles();
  for (const difference of divergences(server, { A: copyOf(A), B: copyOf(B) })) found.violations.push(`Diverged step ${step}: ${difference}`);
  const verdict = classify(run.ledger, server, [clashesOf(A), clashesOf(B)]);
  wordViolations(found, step, verdict);
  markViolations(found, step, classifyMarks(run.marks, server, [clashesOf(A), clashesOf(B)]));
  found.counts = verdict.counts;
}

export async function settle(run: Run): Promise<void> {
  say(run, 'settle');
  const devices = Object.values(run.world.devices);
  if (!await rest(run)) {
    const pending = devices.map((d) => `${d.name} pending ${JSON.stringify(d.sync.pending())} and ${d.ops.pending()} ops`).join(', ');
    run.found.violations.push(`Unsettled step ${run.steps.length}: not at rest after ${ROUNDS} rounds (${pending})`);
  }
  for (const d of devices) if (run.rng.chance(0.7)) d.sync.saveIndex();
  await check(run);
}
