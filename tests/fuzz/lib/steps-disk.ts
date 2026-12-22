// The composite step about the server's disk: a write fails, or the server dies, at one of the
// calls a send or an op makes. A new server opens on the same folders, the device tries again,
// sometimes after the other device has written more, and a settle follows.
import { editUnit, paragraphUnits, PATHS, unitCount, withBlocks, type ClashHow } from './content.ts';
import type { DiskFault } from './disk.ts';
import { change, detail, fileOf, readText, runTick, say, viaStore, type Run } from './run.ts';
import { rest, settle } from './settle.ts';
import { stepMark } from './steps-ops.ts';
import { endStuck } from './steps-git.ts';
import type { Device } from './world.ts';

/** The files the server merges. */
const MERGED = ['book-a/chapters/c1.html', 'book-a/chapters/c2.html', 'book-b/chapters/c1.html', 'wiki/Harbour.html', 'library.json', 'book-a/book.json'] as const;

export type Action = 'merge' | 'put' | 'op';

export interface DiskStep {
  fault?: DiskFault;
  action?: Action;
  /** For a merge: the file, and how the two devices' changes of it meet. */
  path?: string;
  overlap?: Overlap;
  /** Whether the other device writes again before the retry. */
  more?: boolean;
}

/** How many calls each action makes, so a fault can land on any of them. */
const CALLS: Record<Action, { rename: number; any: number }> = { merge: { rename: 8, any: 29 }, put: { rename: 2, any: 7 }, op: { rename: 2, any: 10 } };

function chooseDiskFault(run: Run, action: Action): DiskFault {
  if (run.rng.chance(0.55)) return { mode: 'die', after: run.rng.int(CALLS[action].any) };
  const code = run.rng.pick(['ENOSPC', 'EPERM'] as const);
  // an EPERM is tried eight times: fewer clear part way, eight last it out
  const times = code === 'ENOSPC' ? 1 : run.rng.chance(0.7) ? 8 : 1 + run.rng.int(7);
  return { mode: 'fail', after: run.rng.int(CALLS[action].rename), code, times };
}

/**
 * The units a merge can take both sides' changes of: a page's paragraphs, as the server keeps
 * no suggestion for a change anywhere else and refuses the send, and any key of a JSON file.
 */
function mergeable(path: string, text: string): number[] {
  if (path.endsWith('.html')) return paragraphUnits(path, text);
  return Array.from({ length: unitCount(path, text) || 1 }, (_, i) => i);
}

/** How the two devices' changes meet: on one unit, apart, or both, which writes every file a merge can. */
export type Overlap = 'clash' | 'apart' | 'both';

/** Changes units of `path` on each device as `overlap` says, with the first one's sent. */
async function diverge(run: Run, first: Device, second: Device, path: string, overlap: Overlap): Promise<void> {
  await rest(run);
  if (readText(fileOf(first, path)) === null) await viaStore(run, first, path);
  if (path.endsWith('.html')) {
    await first.sync.write([''], () => { change(run, fileOf(first, path), path, first.name, (before, mint) => withBlocks(run.rng, path, before!, 3, mint, 'p')); });
  }
  await rest(run);
  first.link.online = false;
  second.link.online = false;
  const units = mergeable(path, readText(fileOf(first, path))!);
  const at = run.rng.int(units.length);
  // two apart: changes of neighbouring blocks are one clash to the merge
  const [same, other] = [units[at], units[(at + 2) % units.length]];
  const theirs = { clash: [same], apart: [other], both: [same, other] }[overlap];
  const made: string[] = [];
  // the higher unit first, so a delete does not move the one still to be changed
  for (const [d, unit] of [[first, same], ...theirs.sort((a, b) => b - a).map((u) => [second, u] as const)] as const) {
    const how: ClashHow = run.rng.chance(0.85) ? 'append' : 'delete';
    await d.sync.write([''], () => {
      made.push(`${d.name}: ${change(run, fileOf(d, path), path, d.name, (before, mint) => editUnit(run.rng, path, before!, unit, how, mint))}`);
    });
  }
  detail(run, made.join(', '));
  first.link.online = true;
  await runTick(run, first, true);
  second.link.online = true;
}

/** The faulted call: the second device's send of its change, or its op. */
async function act(run: Run, action: Action, d: Device, fault: DiskFault): Promise<void> {
  run.world.armDisk(fault);
  if (action === 'op') await stepMark(run, { d, fault: null });
  else await runTick(run, d, run.rng.chance(0.5));
  run.world.armDisk(null);
}

/** What the faulted call is to work on: a merge of two changes, or a change not yet sent. */
async function prepare(run: Run, action: Action, first: Device, second: Device, path: string, o: DiskStep): Promise<void> {
  await rest(run);
  if (action === 'merge') await diverge(run, first, second, path, o.overlap ?? run.rng.weighted({ clash: 30, apart: 30, both: 40 }));
  if (action === 'put') await viaStore(run, second, path);
  second.link.online = true;
}

/** A new server, if the fault ended the old one. */
async function reopen(run: Run): Promise<void> {
  if (!run.world.serverDead()) return;
  say(run, 'a new server opens on the same folders');
  await run.world.restartServer();
  run.events.serverDeaths += 1;
}

export async function stepDisk(run: Run, o: DiskStep = {}): Promise<void> {
  const { A, B } = run.world.devices;
  const [first, second] = run.rng.chance(0.5) ? [A, B] : [B, A];
  const action = o.action ?? run.rng.weighted({ merge: 70, put: 15, op: 15 });
  const fault = o.fault ?? chooseDiskFault(run, action);
  const path = o.path ?? run.rng.pick(action === 'merge' ? MERGED : PATHS);
  const what = fault.mode === 'die' ? 'dies at call' : `fails (${fault.code} x${fault.times ?? 1}) at rename`;
  await endStuck(run);
  say(run, `the server ${what} ${fault.after} of ${second.name}'s ${action}${action === 'op' ? '' : ` of ${path}`}`);
  await prepare(run, action, first, second, path, o);
  await act(run, action, second, fault);
  run.events.diskSteps += 1;
  await reopen(run);
  if (o.more ?? run.rng.chance(0.4)) {
    say(run, `${first.name} writes again and ticks before ${second.name} tries again`);
    first.link.online = true;
    await viaStore(run, first, path);
    await runTick(run, first, true);
  }
  say(run, `${second.name} tries again`);
  await runTick(run, second, true);
  await settle(run);
}
