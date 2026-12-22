// A settle point: both devices online and ticking until nothing moves, then the oracle.
import { createHash } from 'node:crypto';
import path from 'node:path';
import { splitKept } from './clashes.ts';
import { allAlike, cameBack, owedFaults, remoteMerged } from './gone.ts';
import { settled, writtenAfter } from './limits.ts';
import { classifyMarks, markViolations } from './marks.ts';
import { classify, divergences, hiddenWords, listFaults, settleLedger, type Files } from './oracle.ts';
import { say, type Run } from './run.ts';
import { endStuck } from './steps-git.ts';
import { look } from './window.ts';
import { hiddenViolations, listViolations, proposedDeletions, wordViolations } from './violations.ts';
import { readFiles, type Device } from './world.ts';

const ROUNDS = 8;
/** Longer than the ten minutes a device leaves a chapter in no list before it lists it. */
export const LONG_WAIT_MS = 11 * 60_000;

/** A device's copy as the sync sees it: without the app store's own catalog and JSON spares, and what a refused swap left. */
export const copyOf = (d: Device): Files => new Map([...readFiles(d.root, ['.neo-sync', '_catalog.txt'])].filter(([p]) => !p.endsWith('.json.bak') && !p.endsWith('.tmp')));
export const clashesOf = (d: Device): Files => readFiles(path.join(d.root, '.neo-sync', 'clashes'));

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
    if (after === before && [A, B].every((d) => d.sync.pending().length === 0 && d.ops.pending() === 0)) {
      allAlike(run.gone, { origin: false });
      return true;
    }
    before = after;
  }
  return false;
}

async function check(run: Run): Promise<void> {
  const { A, B } = run.world.devices;
  const { found } = run;
  const step = run.steps.length;
  const server = await run.world.serverFiles();
  for (const p of run.world.unservable) found.violations.push(`Diverged step ${step}: the server lists ${p} and cannot serve it`);
  for (const difference of divergences(server, { A: copyOf(A), B: copyOf(B) })) found.violations.push(`Diverged step ${step}: ${difference}`);
  const verdict = classify(run.ledger, server, [clashesOf(A), clashesOf(B)], run.world.origin.files());
  settleLedger(run.ledger, server);
  Object.assign(found, { why: run.unseen, limits: run.limits, hint: (word: string) => writtenAfter(run.limits, run.gone, word) ?? run.twins.get(word) ?? null });
  wordViolations(found, step, verdict, proposedDeletions(server));
  hiddenViolations(found, step, hiddenWords(run.ledger, server, [clashesOf(A), clashesOf(B)]));
  listViolations(found, step, owedFaults(run.gone, server, listFaults(server)));
  if (run.world.syncStatus().state === 'ok') remoteMerged(run.gone);
  found.violations.push(...cameBack(run.gone, step, server, run.limits.mayReturn));
  settled(run.limits, new Set(verdict.duplicated.map((o) => o.token)));
  allAlike(run.gone, { origin: true });
  markViolations(found, step, classifyMarks(run.marks, server, [clashesOf(A), clashesOf(B)]));
  found.counts = verdict.counts;
  found.kept = splitKept(verdict.deviceOnly, run.world.keptCopies());
}

/**
 * Ends a stuck rebase, then: the devices to the server, the server with its remote, and back to
 * the devices. Then the devices' clock passes what they wait out, and they come to rest again.
 */
export async function settle(run: Run): Promise<void> {
  await endStuck(run);
  say(run, 'settle');
  const devices = Object.values(run.world.devices);
  const first = await rest(run);
  await run.world.sync();
  const second = await rest(run);
  run.world.passTime(LONG_WAIT_MS);
  // by then some of the windows have looked at the disk, and saved what they made of it
  for (const w of [...run.windows.values()]) if (run.rng.chance(0.5)) await look(w);
  if (!await rest(run) || !first || !second) {
    const pending = devices.map((d) => `${d.name} pending ${JSON.stringify(d.sync.pending())} and ${d.ops.pending()} ops`).join(', ');
    run.found.violations.push(`Unsettled step ${run.steps.length}: not at rest after ${ROUNDS} rounds (${pending})`);
  }
  for (const d of devices) if (run.rng.chance(0.7)) d.sync.saveIndex();
  await check(run);
}
