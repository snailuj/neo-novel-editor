// A settle point: both devices online and ticking until nothing moves, then the oracle.
import { createHash } from 'node:crypto';
import path from 'node:path';
import { say, type Run } from './actions.ts';
import { classify, divergences, type Counts, type Files } from './oracle.ts';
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

/** Ticks A and B in turn; false when eight rounds do not bring them to rest. */
async function rest(run: Run): Promise<boolean> {
  const { A, B } = run.world.devices;
  for (let before = fingerprint(run), round = 0; round < ROUNDS; round += 1) {
    await A.sync.tick();
    await B.sync.tick();
    const after = fingerprint(run);
    if (after === before && A.sync.pending().length === 0 && B.sync.pending().length === 0) return true;
    before = after;
  }
  return false;
}

export interface Findings {
  violations: string[];
  /** Words already reported lost, so each is reported once. */
  lost: Set<string>;
  /** Each doubled word, with the settle point that first showed it. */
  duplicated: Map<string, string>;
  counts: Counts | null;
}

async function check(run: Run, found: Findings): Promise<void> {
  const { A, B } = run.world.devices;
  const step = run.steps.length;
  const server = await run.world.serverFiles();
  for (const difference of divergences(server, { A: copyOf(A), B: copyOf(B) })) found.violations.push(`step ${step}: ${difference}`);
  const verdict = classify(run.ledger, server, [clashesOf(A), clashesOf(B)]);
  for (const { token, path: p } of verdict.lost) {
    if (found.lost.has(token)) continue;
    found.lost.add(token);
    found.violations.push(`step ${step}: lost ${token}, written to ${p}`);
  }
  for (const { token, path: p } of verdict.duplicated) {
    if (!found.duplicated.has(token)) found.duplicated.set(token, `step ${step}: ${token} stands twice on ${p}`);
  }
  found.counts = verdict.counts;
}

export async function settle(run: Run, found: Findings): Promise<void> {
  say(run, 'settle');
  const devices = Object.values(run.world.devices);
  for (const d of devices) d.link.online = true;
  if (!await rest(run)) {
    const pending = devices.map((d) => `${d.name} pending ${JSON.stringify(d.sync.pending())}`).join(', ');
    found.violations.push(`step ${run.steps.length}: not settled after ${ROUNDS} rounds (${pending})`);
  }
  for (const d of devices) if (run.rng.chance(0.7)) d.sync.saveIndex();
  await check(run, found);
}
