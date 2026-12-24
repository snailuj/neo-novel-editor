// The composite step about the server's disk: a write fails, or the server dies, at one of the
// calls a send or an op makes. A new server opens on the same folders, the device tries again,
// sometimes after the other device has written more, and a settle follows.
import { PATHS } from './content.ts';
import type { DiskFault } from './disk.ts';
import { chaptered, judgeOrders, placesOf, setOrder, swapped } from './order.ts';
import { twoChanges, type Meet } from './meet.ts';
import { change, detail, fileOf, readText, reopen, runTick, say, viaStore, type Run } from './run.ts';
import { rest, settle } from './settle.ts';
import { stepMark } from './steps-ops.ts';
import { apply, chooseHows, roomy } from './steps-sync.ts';
import { endStuck } from './steps-git.ts';
import type { Device } from './world.ts';

/** The files the server merges. */
const MERGED = ['book-a/chapters/c1.html', 'book-a/chapters/c2.html', 'book-b/chapters/c1.html', 'wiki/Harbour.html', 'library.json', 'book-a/book.json'] as const;

export type Action = 'merge' | 'put' | 'op';

export interface DiskStep {
  fault?: DiskFault;
  action?: Action;
  /** The file, and for a merge how the two devices' changes of it meet. */
  path?: string;
  overlap?: Overlap;
  /** Whether the other device writes again before the retry. */
  more?: boolean;
}

/** How many calls each action makes, so a fault can land on any of them. */
const CALLS: Record<Action, { rename: number; any: number }> = { merge: { rename: 6, any: 21 }, put: { rename: 4, any: 15 }, op: { rename: 2, any: 10 } };

/** The swap of the page itself in a merged write: the next after the one of the save's marker. */
const PAGE_SWAP: DiskFault = { mode: 'fail', after: 1, code: 'ENOSPC', times: 1 };

function chooseDiskFault(run: Run, action: Action): DiskFault {
  if (run.rng.chance(0.55)) return { mode: 'die', after: run.rng.int(CALLS[action].any) };
  const code = run.rng.pick(['ENOSPC', 'EPERM'] as const);
  // an EPERM is tried eight times: fewer clear part way, eight last it out
  const times = code === 'ENOSPC' ? 1 : run.rng.chance(0.7) ? 8 : 1 + run.rng.int(7);
  return { mode: 'fail', after: run.rng.int(CALLS[action].rename), code, times };
}

/**
 * How the two devices' changes meet: apart, which merges; touching, which is refused; or both
 * moving the chapters of a book about, which merges and writes the sync report.
 */
export type Overlap = 'clash' | 'apart' | 'order';

const chooseOverlap = (run: Run): Overlap => run.rng.weighted({ clash: 20, apart: 55, order: 25 });

/** What is asked of the server once the history has settled. */
type Judge = () => Promise<void>;

const setKey = (text: string, key: string, value: string) => ({ name: `set key ${key}`, after: `${JSON.stringify({ ...JSON.parse(text) as object, [key]: value }, null, 2)}\n` });

/** Both devices offline move neighbouring chapters about, the moves touching, and the first sends. */
async function divergeOrder(run: Run, first: Device, second: Device, path: string): Promise<Judge> {
  const book = path.split('/')[0];
  const order = await chaptered(run, first, book);
  first.link.online = false;
  second.link.online = false;
  const [stands, dropped] = placesOf(order.length, 'same').map((at) => swapped(order, at));
  await setOrder(run, first, book, stands);
  await setOrder(run, second, book, dropped);
  // another key of the list too, so the merge writes the list as well as its report
  await second.sync.write([''], () => { change(run, fileOf(second, path), path, second.name, (before, mint) => setKey(before!, 'note', mint())); });
  detail(run, `${first.name} orders ${stands.join()}, ${second.name} ${dropped.join()}`);
  return () => judgeOrders(run, second, book, { first: stands, second: dropped, merged: null });
}

/** Both devices offline change one file, apart or touching. */
async function divergeFile(run: Run, first: Device, second: Device, path: string, meet: Meet): Promise<void> {
  await roomy(run, first, path);
  first.link.online = false;
  second.link.online = false;
  const sides = twoChanges(run.rng, path, readText(fileOf(first, path))!, meet);
  const hows = chooseHows(run);
  const mine = await apply(run, first, path, sides[0], hows[0]);
  detail(run, `${mine}, ${await apply(run, second, path, sides[1], hows[1])}`);
}

/** Changes `path` on each device as `overlap` says, with the first one's sent. */
async function diverge(run: Run, first: Device, second: Device, path: string, overlap: Overlap): Promise<Judge | null> {
  let judge: Judge | null = null;
  if (overlap === 'order') judge = await divergeOrder(run, first, second, path);
  else await divergeFile(run, first, second, path, overlap === 'apart' ? 'apart' : run.rng.weighted({ same: 70, beside: 30 }));
  first.link.online = true;
  await runTick(run, first, true);
  second.link.online = true;
  return judge;
}

/** The faulted call: the second device's send of its change, or its op. */
async function act(run: Run, action: Action, d: Device, fault: DiskFault): Promise<void> {
  run.world.armDisk(fault);
  if (action === 'op') await stepMark(run, { d, fault: null });
  else await runTick(run, d, run.rng.chance(0.5));
  run.world.armDisk(null);
}

/** What the faulted call is to work on: a merge of two changes, or a change not yet sent. */
async function prepare(run: Run, action: Action, first: Device, second: Device, path: string, overlap: Overlap): Promise<Judge | null> {
  await rest(run);
  const judge = action === 'merge' ? await diverge(run, first, second, path, overlap) : null;
  if (action === 'put') await viaStore(run, second, path);
  second.link.online = true;
  return judge;
}

/** The file a step works on, where the caller has not said; chapters are moved about in a book. */
function choosePath(run: Run, action: Action, overlap: Overlap): string {
  if (action !== 'merge') return run.rng.pick(PATHS);
  return overlap === 'order' ? run.rng.pick(['book-a/book.json', 'book-b/book.json']) : run.rng.pick(MERGED);
}

/** What fails, and of what: what the caller has said, or what comes up. */
function choose(run: Run, o: DiskStep): { action: Action; fault: DiskFault; overlap: Overlap; path: string } {
  const action = o.action ?? run.rng.weighted({ merge: 70, put: 15, op: 15 });
  if (action === 'merge' && !o.fault && !o.overlap && !o.path && run.rng.chance(0.45)) {
    return { action, fault: { ...PAGE_SWAP }, overlap: 'apart', path: run.rng.pick(MERGED.filter((p) => p.endsWith('.html'))) };
  }
  const fault = o.fault ?? chooseDiskFault(run, action);
  const overlap = o.overlap ?? chooseOverlap(run);
  return { action, fault, overlap, path: o.path ?? choosePath(run, action, overlap) };
}

export async function stepDisk(run: Run, o: DiskStep = {}): Promise<void> {
  const { A, B } = run.world.devices;
  const [first, second] = run.rng.chance(0.5) ? [A, B] : [B, A];
  const { action, fault, overlap, path } = choose(run, o);
  const what = fault.mode === 'die' ? 'dies at call' : `fails (${fault.code} x${fault.times ?? 1}) at rename`;
  await endStuck(run);
  say(run, `the server ${what} ${fault.after} of ${second.name}'s ${action}${action === 'op' ? '' : ` of ${path}`}`);
  const judge = await prepare(run, action, first, second, path, overlap);
  await act(run, action, second, fault);
  run.events.diskSteps += 1;
  await reopen(run);
  const more = o.more ?? run.rng.chance(0.4);
  if (more) {
    say(run, `${first.name} writes again and ticks before ${second.name} tries again`);
    first.link.online = true;
    await viaStore(run, first, path);
    await runTick(run, first, true);
  }
  say(run, `${second.name} tries again`);
  await runTick(run, second, true);
  await settle(run);
  // a later write of the list may have deleted it
  if (!more) await judge?.();
}
