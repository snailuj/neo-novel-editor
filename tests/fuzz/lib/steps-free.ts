// A long stretch with no settle and no script: every device has one book open, and whatever a
// writer, the disks, the line and the clock do comes in any order. What it finds, nobody led it to.
import { BOOKS, chapterPath } from './books.ts';
import { halves } from './content.ts';
import { failOnce, healDisks, lockFile, unreadable } from './device-disk.ts';
import type { FaultKind } from './faults.ts';
import { wordsIn } from './oracle.ts';
import { crash, detail, duringCall, fileOf, mintFor, runTick, say, type Run } from './run.ts';
import { LONG_WAIT_MS, rest, settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import { restWithBook, sharedBook, type BookId } from './steps-list.ts';
import { typesAhead } from './steps-trouble.ts';
import { acts, takesBack } from './steps-undo.ts';
import { closes } from './window-leave.ts';
import { addBlank, chaptersIn, footnoteOut, look, moveTo, pageOf, reopen, retitle, savePlace, sigOf, stick, throwAway, typeIn, windowOn, type Win } from './window.ts';
import { keyOfEntry } from './window-sides.ts';
import { rng } from './rng.ts';
import type { Device, Name } from './world.ts';

const PAGE = '<html><body><h1>Not now</h1></body></html>';
/** A chapter keeps to a size a writer could take in, so the words of a stretch are spread out. */
const typable = (w: Win): string[] => w.meta.chapterOrder.filter((id) => !w.unloaded.has(id));
const lastPart = (w: Win, id: string): [string, string] | null => {
  const page = pageOf(w, id);
  const at = page.lastIndexOf('<p>');
  return at > 0 && wordsIn(page.slice(at)).length ? [page.slice(0, at), page.slice(at)] : null;
};

type Doing = (w: Win) => unknown;
/** What a writer does in a window: each says what it needs, or it is not drawn. */
const WINDOW: Record<string, { weight: number; can(w: Win): boolean; do: Doing }> = {
  type: { weight: 22, can: (w) => typable(w).length > 0, async do(w) {
    const id = w.run.rng.pick(typable(w));
    const word = mintFor(w.run, w.d.name)();
    detail(w.run, `${w.d.name} types ${word} in ${id}`);
    await typeIn(w, id, `${pageOf(w, id)}<p>${word}</p>`);
    w.run.events.windowTyping += 1;
  } },
  ahead: { weight: 8, can: (w) => typable(w).length > 0, do: (w) => typesAhead(w, w.run.rng.pick(typable(w))) },
  look: { weight: 14, can: () => true, async do(w) { await look(w); w.run.events.windowLooks += 1; detail(w.run, `${w.d.name} looks and holds ${w.meta.chapterOrder.join()}`); } },
  flush: { weight: 10, can: () => true, async do(w) { await savePlace(w); w.run.events.windowSaves += 1; detail(w.run, `${w.d.name} flushes`); } },
  split: { weight: 10, can: (w) => w.meta.chapterOrder.length < 7 && splittable(w).length > 0, async do(w) { if (await acts(w, 'split', w.run.rng.pick(splittable(w)))) w.run.events.windowSplits += 1; } },
  merge: { weight: 7, can: (w) => mergeable(w).length > 0, async do(w) { if (await acts(w, 'merge', w.run.rng.pick(mergeable(w)))) w.run.events.windowMerges += 1; } },
  delete: { weight: 3, can: (w) => chaptersIn(w).length > 1, async do(w) { if (await acts(w, 'delete', w.run.rng.pick(listedHere(w)))) w.run.events.windowDeletes += 1; } },
  darlings: { weight: 5, can: (w) => chaptersIn(w).length > 1, do: (w) => acts(w, 'darlings', w.run.rng.pick(listedHere(w))) },
  add: { weight: 5, can: (w) => w.meta.chapterOrder.length < 7, do: async (w) => {
    const at = w.run.rng.int(w.meta.chapterOrder.length + 1);
    detail(w.run, `${w.d.name} adds ${await addBlank(w, at)}, blank, at ${at}`);
    w.run.events.windowAdds += 1;
  } },
  move: { weight: 4, can: (w) => w.meta.chapterOrder.length > 1, do: async (w) => {
    const { rng: r, events } = w.run;
    const id = r.pick(w.meta.chapterOrder);
    // to any place but its own
    const at = (w.meta.chapterOrder.indexOf(id) + 1 + r.int(w.meta.chapterOrder.length - 1)) % w.meta.chapterOrder.length;
    await moveTo(w, id, at);
    events.windowMoves += 1;
    detail(w.run, `${w.d.name} moves ${id} to ${at} and holds ${w.meta.chapterOrder.join()}`);
  } },
  title: { weight: 2, can: () => true, do: async (w) => {
    // written after what the title says already: typed over, its words would be gone by the writer's own hand
    const title = `${String(w.meta.title ?? '').replace(/ No\. \d+$/, '')} No. ${w.run.rng.int(1000)}`;
    await retitle(w, title);
    w.run.events.windowTitles += 1;
    detail(w.run, `${w.d.name} calls the book ${title}`);
  } },
  undo: { weight: 13, can: (w) => w.undo.length > 0, do: (w) => takesBack(w) },
  redo: { weight: 16, can: (w) => w.redo.length > 0, do: (w) => takesBack(w, true) },
  stick: { weight: 3, can: (w) => listedHere(w).length > 0, do: async (w) => {
    const [word, id] = [mintFor(w.run, w.d.name)(), w.run.rng.pick(listedHere(w))];
    detail(w.run, `${w.d.name} sticks ${word} to ${id}`);
    await stick(w, id, word);
  } },
  footnote: { weight: 3, can: (w) => listedHere(w).some((id) => lastPart(w, id)), do: async (w) => {
    const id = w.run.rng.pick(listedHere(w).filter((c) => lastPart(w, c)));
    const [stays, goes] = lastPart(w, id)!;
    detail(w.run, `${w.d.name} deletes the footnote ${wordsIn(goes).join()} of ${id}`);
    await footnoteOut(w, id, [stays, goes]);
  } },
  throw: { weight: 4, can: (w) => w.run.mixed.has('throw') && w.sides.darlings.now.length > 0, do: async (w) => {
    const entry = w.run.rng.pick(w.sides.darlings.now);
    detail(w.run, `${w.d.name} deletes ${wordsIn(JSON.stringify(entry)).join()} from Darlings forever`);
    await throwAway(w, keyOfEntry(entry));
  } },
  close: { weight: 4, can: () => true, async do(w) { await closes(w); reopen(w.run, w.d, w.book); } },
};
const listedHere = (w: Win) => w.meta.chapterOrder.filter((id) => !w.unloaded.has(id));
const splittable = (w: Win) => listedHere(w).filter((id) => lastPart(w, id) && halves(w.run.rng, pageOf(w, id)) !== null);
const mergeable = (w: Win) => listedHere(w).filter((id) => { const at = w.meta.chapterOrder.indexOf(id); return at > 0 && !w.unloaded.has(w.meta.chapterOrder[at - 1]); });

interface Place { run: Run; d: Device; book: BookId }
/** One thing a writer does in the window, if it has the book open. */
async function inWindow({ run, d, book }: Place): Promise<void> {
  const w = windowOn(run, d, book);
  if (w) await WINDOW[run.rng.weighted(weigh(WINDOW, (x) => x.can(w)))].do(w);
}
const anyFile = ({ run, d, book }: Place): string => {
  const ids = windowOn(run, d, book)?.meta.chapterOrder ?? [];
  return run.rng.pick([`${book}/book.json`, `${book}/darlings.json`, `${book}/stickies.json`, ...ids.map((id) => chapterPath(book, id)), ...ids.map((id) => chapterPath(book, id))]);
};

/** One tick or send, whose line may fail in it. */
async function sends({ run, d }: Place, whole: boolean): Promise<void> {
  const { link } = d;
  if (link.online && run.rng.chance(0.35)) {
    const kind = run.rng.pick<FaultKind>(['drop-before', 'drop-after', 'drop-after', 'crash-after']);
    link.fault = { kind, after: run.rng.int(4), on: run.rng.pick(['put', 'put', 'get', 'remove'] as const), ...(run.rng.chance(0.4) ? { cut: true as const } : {}) };
    run.events.freeFaults += 1;
    detail(run, `${d.name}'s next call meets ${kind} on ${link.fault.on}`);
  }
  detail(run, `${d.name} ${whole ? 'ticks' : 'sends'}`);
  if (whole) { await runTick(run, d, run.rng.chance(0.6)); return; }
  const crashes = link.fault?.kind === 'crash-after';
  if (crashes) link.fault = null;
  try { await d.sync.push(); } finally { link.fault = null; link.cut = false; }
}

/** What the world does round the windows. */
const WORLD: Record<string, { weight: number; do(at: Place): unknown }> = {
  tick: { weight: 34, do: (at) => sends(at, true) },
  send: { weight: 16, do: (at) => sends(at, false) },
  pull: { weight: 5, async do({ run, d }) { detail(run, `${d.name} pulls`); await d.sync.pull(); run.events.freePulls += 1; } },
  meanwhile: { weight: 12, async do(at) {
    const { run, d } = at;
    if (!d.link.online || d.link.fault) return;
    const [on, phase] = [run.rng.pick(['put', 'put', 'get', 'remove'] as const), run.rng.pick(['before', 'after'] as const)];
    const who = run.rng.chance(0.6) ? d : run.rng.pick(run.world.all);
    detail(run, `${d.name} ticks, and ${phase === 'before' ? 'as it asks' : 'before it hears the answer'} to ${on} a file`);
    const met = await duringCall(run, d, { on, phase }, () => runTick(run, d, run.rng.chance(0.6)), () => inWindow({ ...at, d: who }));
    if (met) run.events.freeMeanwhile += 1;
  } },
  again: { weight: 5, do(at) {
    const { run, d } = at;
    if (d.link.again) return;
    const kind = run.rng.pick(['drop-before', 'drop-after'] as const);
    const [on, path, left] = [run.rng.pick(['put', 'put', 'get', 'remove'] as const), anyFile(at), 3 + run.rng.int(6)];
    d.link.again = { kind, on, path, left };
    run.events.freeRepeats += 1;
    detail(run, `${d.name}'s next ${left} calls to ${on} ${path} meet ${kind}`);
  } },
  break: { weight: 4, async do({ run, book }) {
    const half = 60_000 * (6 + run.rng.int(20));
    detail(run, `${half / 30_000} minutes pass with the apps open`);
    for (let n = 0; n < 2; n += 1) {
      run.world.passTime(half);
      for (const d of run.world.all) {
        if (d.link.online) await runTick(run, d, run.rng.chance(0.6));
        const w = windowOn(run, d, book);
        if (w && run.rng.chance(0.7)) await look(w);
      }
    }
    run.events.freeBreaks += 1;
  } },
  line: { weight: 5, do({ run, d }) { d.link.online = !d.link.online; detail(run, `${d.name} goes ${d.link.online ? 'online' : 'offline'}`); } },
  wall: { weight: 7, do(at) {
    const { run, d } = at;
    if (d.link.wall) { d.link.wall = null; detail(run, `${d.name}'s wall is gone`); return; }
    const [on, status, p] = [run.rng.pick(['put', 'get'] as const), run.rng.pick([403, 413, 500, 503] as const), anyFile(at)];
    d.link.wall = { path: p, on, answer: () => ({ status, body: PAGE }) };
    detail(run, `from now on ${d.name}'s ${on} of ${p} gets ${status}`);
  } },
  once: { weight: 5, do(at) { refuses(at, true); } },
  lock: { weight: 5, do(at) { refuses(at, false); } },
  hold: { weight: 4, do(at) {
    const { run, d, book } = at;
    const ids = windowOn(run, d, book)?.meta.chapterOrder ?? [];
    if (!ids.length) return;
    const p = chapterPath(book, run.rng.pick(ids));
    unreadable.add(fileOf(d, p));
    run.events.freeHeld += 1;
    detail(run, `another program holds ${p} on ${d.name}`);
  } },
  heal: { weight: 9, do({ run }) { healDisks(); detail(run, 'the disks are well again'); } },
  time: { weight: 5, do({ run }) {
    const ms = run.rng.chance(0.7) ? 1000 * (1 + run.rng.int(50)) : LONG_WAIT_MS;
    run.world.passTime(ms);
    detail(run, `${ms / 1000} seconds pass`);
  } },
  crash: { weight: 2, do({ run, d }) { detail(run, `${d.name} crashes`); crash(run, d); } },
};
function refuses(at: Place, once: boolean): void {
  const p = anyFile(at);
  const file = fileOf(at.d, p);
  if (once) failOnce(file, at.run.rng.pick(['open', 'rename'] as const), at.run.rng.pick(['ENOSPC', 'EPERM', 'EBUSY'] as const)); else lockFile(file, 'EBUSY');
  at.run.events.freeRefusals += 1;
  detail(at.run, `${at.d.name}'s disk refuses ${p} ${once ? 'once' : 'from now on'}`);
}

const weigh = <T extends { weight: number }>(all: Record<string, T>, can: (x: T) => boolean = () => true) =>
  Object.fromEntries(Object.entries(all).map(([k, x]) => [k, can(x) ? x.weight : 0]));

/** One thing of a stretch. Its own choices come from its own seed, so a stretch replayed without some of its things does the rest much as before. */
export interface FreeOp { d: Name; kind: string; seed: number }

async function does(at: Place, op: FreeOp): Promise<boolean> {
  const { run, d, book } = at;
  const mine = run.rng;
  run.rng = rng(op.seed);
  try {
    if (op.kind in WORLD) { await WORLD[op.kind].do(at); return true; }
    const w = windowOn(run, d, book);
    if (!w || !WINDOW[op.kind].can(w)) return false;
    await WINDOW[op.kind].do(w);
    return true;
  } finally { run.rng = mine; }
}

/** The next things a stretch does, on one device: something of the world's, or a few in a window before it looks again. */
async function nextThings(at: Place, done: FreeOp[]): Promise<void> {
  const { run, d, book } = at;
  const go = async (kind: string) => {
    const op = { d: d.name, kind, seed: run.rng.int(2 ** 31) };
    if (await does(at, op)) done.push(op);
  };
  if (run.rng.chance(0.42)) { await go(run.rng.weighted(weigh(WORLD))); return; }
  for (let n = 1 + run.rng.int(3); n > 0; n -= 1) {
    const w = windowOn(run, d, book);
    if (!w) { detail(run, `${d.name} has no list to open the book by`); return; }
    await go(run.rng.weighted(weigh(WINDOW, (x) => x.can(w))));
  }
}

/** The disks and the line are well again, and the app's next flush, 20 seconds later, puts down what each window still owes. */
async function comesToAnEnd(run: Run): Promise<void> {
  healDisks();
  for (const d of run.world.all) Object.assign(d.link, { online: true, wall: null, fault: null, again: null, cut: false });
  for (const w of [...run.windows.values()]) {
    if (w.unsaved.size || w.sides.darlings.pending || w.sides.stickies.pending || sigOf(w.meta) !== w.savedSig) await savePlace(w);
  }
}

async function replays(run: Run, book: BookId, ops: readonly FreeOp[]): Promise<void> {
  for (const op of ops) await does({ run, d: run.world.all.find(({ name }) => name === op.d)!, book }, op);
}
async function plays(run: Run, book: BookId, length: number, done: FreeOp[]): Promise<void> {
  const { all } = run.world;
  let [d] = all;
  for (let n = 0; n < length; n += 1) {
    if (run.rng.chance(0.45)) d = run.rng.pick(all.filter((one) => one !== d));
    await nextThings({ run, d, book }, done);
  }
}

/** `ops`: the things to do, for a stretch that is replayed. */
export interface FreeStep { length?: number; book?: BookId; ops?: readonly FreeOp[] }

/** Every device's window on two shared chapters at least, then the stretch, then a settle; what was done. */
export async function stepFree(run: Run, o: FreeStep = {}): Promise<FreeOp[]> {
  const { all } = run.world;
  const [A] = all;
  const book = o.book ?? run.rng.pick(BOOKS);
  const done: FreeOp[] = [];
  const { replay, rng: whole } = run;
  const ops = o.ops ?? (replay?.nth === run.stretches.length ? replay.ops : undefined);
  run.stretches.push(done);
  await endStuck(run);
  say(run, `a free stretch in ${all.length} windows on ${book}`);
  if (!await restWithBook(run, A, book)) return done;
  await sharedBook(run, A, book, 2);
  await rest(run);
  for (const d of all) if (!run.windows.get(`${d.name}/${book}`) || run.rng.chance(0.7)) reopen(run, d, book);
  const length = o.length ?? 12 + run.rng.int(30);
  // its own numbers: played again from its list, which draws none, it leaves the history's where they were
  run.rng = rng(whole.int(2 ** 31));
  try {
    await (ops ? replays(run, book, ops) : plays(run, book, length, done));
  } finally { run.rng = whole; await comesToAnEnd(run); }
  run.events.freeStretches += 1;
  if (all.length > 2) run.events.freeThirds += 1;
  await settle(run);
  return done;
}
