// A settle point: both devices online and ticking until nothing moves, then the oracle.
import { createHash } from 'node:crypto';
import path from 'node:path';
import { BOOKS } from './books.ts';
import { splitKept } from './clashes.ts';
import { allAlike, cameBack, owedFaults, remoteMerged } from './gone.ts';
import { settled, writtenAfter } from './limits.ts';
import { classifyMarks, markViolations } from './marks.ts';
import { awaited, looksForLate, stuckNotHere } from './not-here.ts';
import { classify, divergences, hiddenWords, listFaults, owedOnPages, settleLedger, type Files } from './oracle.ts';
import { say, type Run } from './run.ts';
import { endStuck } from './steps-git.ts';
import { thrownBack } from './thrown.ts';
import { look } from './window.ts';
import { itemsIn } from './window-sides.ts';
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
  for (const d of run.world.all) {
    for (const [p, bytes] of [...copyOf(d)].sort(([a], [b]) => (a < b ? -1 : 1))) hash.update(`\0${d.name}\0${p}\0${bytes.byteLength}\0`).update(bytes);
  }
  return hash.digest('hex');
}

/** Ticks the devices in turn, all online; false when eight rounds do not bring them to rest. */
export async function rest(run: Run): Promise<boolean> {
  const { all } = run.world;
  for (const d of all) d.link.online = true;
  for (let before = fingerprint(run), round = 0; round < ROUNDS; round += 1) {
    for (const d of all) await d.sync.tick();
    const after = fingerprint(run);
    if (after === before && all.every((d) => d.sync.pending().length === 0 && d.ops.pending() === 0)) {
      allAlike(run.gone, { origin: false });
      return true;
    }
    before = after;
  }
  return false;
}

/** The words that are in Darlings for a chapter nobody else has touched, by who sent it: they are on no page. */
const sentAlone = ({ sent, ledger, gone }: Run): Set<string> =>
  new Set([...sent].filter(([word, { p, by }]) => gone.deleted.get(p) === by && ledger.written.get(word)?.endsWith('/darlings.json')).map(([word]) => word));

async function check(run: Run): Promise<void> {
  const { all } = run.world;
  const { found } = run;
  const aside = all.map(clashesOf);
  const step = run.steps.length;
  const server = await run.world.serverFiles();
  for (const p of run.world.unservable) found.violations.push(`Diverged step ${step}: the server lists ${p} and cannot serve it`);
  for (const difference of divergences(server, Object.fromEntries(all.map((d) => [d.name, copyOf(d)])))) found.violations.push(`Diverged step ${step}: ${difference}`);
  const verdict = classify(run.ledger, server, aside, run.world.origin.files(), sentAlone(run));
  settleLedger(run.ledger, server);
  owedOnPages(run.ledger, run.besidePage, server);
  Object.assign(found, { why: run.unseen, limits: run.limits, hint: (word: string) => writtenAfter(run.limits, run.gone, word) ?? run.twins.get(word) ?? null });
  wordViolations(found, step, verdict, proposedDeletions(server));
  hiddenViolations(found, step, hiddenWords(run.ledger, server, aside));
  listViolations(found, step, owedFaults(run.gone, server, listFaults(server)));
  if (run.world.syncStatus().state === 'ok') remoteMerged(run.gone);
  found.violations.push(...cameBack(run.gone, step, server));
  found.violations.push(...thrownBack(run.thrown, step, server, itemsIn));
  settled(run.limits, new Set(verdict.duplicated.map((o) => o.token)));
  allAlike(run.gone, { origin: true });
  markViolations(found, step, classifyMarks(run.marks, server, aside));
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
  const devices = run.world.all;
  const first = await rest(run);
  await run.world.sync();
  const second = await rest(run);
  const waited = awaited(run, BOOKS);
  run.world.passTime(LONG_WAIT_MS);
  // by then some of the windows have looked at the disk, and saved what they made of it
  for (const w of [...run.windows.values()]) if (run.rng.chance(0.5)) await look(w);
  const third = await rest(run);
  // the others are left with what they last saw; one with a chapter not here yet has looked by now, and is judged by that
  const fourth = await looksForLate(run) ? await rest(run) : true;
  run.found.violations.push(...stuckNotHere(run, waited));
  if (!first || !second || !third || !fourth) {
    const pending = devices.map((d) => `${d.name} pending ${JSON.stringify(d.sync.pending())} and ${d.ops.pending()} ops`).join(', ');
    run.found.violations.push(`Unsettled step ${run.steps.length}: not at rest after ${ROUNDS} rounds (${pending})`);
  }
  for (const d of devices) if (run.rng.chance(0.7)) d.sync.saveIndex();
  await check(run);
}
