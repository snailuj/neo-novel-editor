// The server's disk under faults. `rename`, `open` and `unlink` of node:fs/promises are wrapped
// once for the process; a call is touched only when a server's own code made it (the async
// context says which server) on a path in that server's library or state folder. A fault either
// fails the next nth rename (or, aimed under the state folder, the nth open or rename there), or
// ends the server at its nth call: that call and every later one of the same server never settles.
import { AsyncLocalStorage } from 'node:async_hooks';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

export type Op = 'open' | 'rename' | 'unlink';
export interface Dirs { library: string; state: string }

export interface DiskFault {
  mode: 'fail' | 'die';
  /** How many calls pass before the one struck: the calls aimed at for `fail`, any call for `die`. */
  after: number;
  /** For `fail`: the call struck, and the folder of the server's state it must be in. Without `under`, any rename. */
  op?: Exclude<Op, 'unlink'>;
  under?: 'state' | 'saves';
  code?: 'ENOSPC' | 'EPERM';
  /** How many tries of the struck call fail, as the server retries an EPERM. */
  times?: number;
}

/** One server's run. */
export interface Life {
  dirs: Dirs;
  fault: DiskFault | null;
  /** The call that goes on failing: a rename to one file, or an aimed call anywhere in one folder. */
  failing: { op: Op; at: string; folder: boolean; code: string; left: number } | null;
  dead: boolean;
  /** What was struck: the mode, the call and the kind of file. */
  struck: string[];
  /** Set from a merge the server made until the save's marker is removed. */
  merging: boolean;
  /** How many of `struck` hit while `merging`. */
  struckInMerge: number;
  onDeath: () => void;
}

export const newLife = (dirs: Dirs, onDeath: () => void = () => {}): Life => ({ dirs, fault: null, failing: null, dead: false, struck: [], merging: false, struckInMerge: 0, onDeath });

const serving = new AsyncLocalStorage<Life>();
/** Runs `fn` as part of `life`: every call it makes, then or later, is that server's. */
export const within = <T>(life: Life, fn: () => T): T => serving.run(life, fn);

const inside = (dir: string, p: string) => p === dir || p.startsWith(dir + path.sep);

/** What the file at `rel` in the library is. */
function libraryKind(rel: string): string {
  if (rel === '.neo/sync-report.json') return 'sync report';
  if (rel.startsWith('.neo/')) return 'side file';
  return rel.endsWith('.html') ? 'page' : 'other library file';
}

function stateKind(op: Op, rel: string): string {
  if (rel === 'save-pending.json') return op === 'unlink' ? 'marker removal' : 'marker';
  if (rel === 'state.json') return 'state.json';
  return rel.startsWith('saves/') ? 'save record' : 'other state file';
}

/** The name a struck call goes by. An open of anything but a temp file syncs a folder or appends to a log. */
export function kindOf(dirs: Dirs, op: Op, target: string, flags = 'r'): string {
  if (path.basename(target).startsWith('.neo-tmp-')) return 'temp file';
  if (op === 'open') return flags === 'wx' ? 'temp file' : 'folder or log';
  const inLibrary = inside(dirs.library, target);
  const rel = path.relative(inLibrary ? dirs.library : dirs.state, target).split(path.sep).join('/');
  return inLibrary ? libraryKind(rel) : stateKind(op, rel);
}

const refusal = (code: string, op: Op, target: string) => Object.assign(new Error(`${code}: harness: injected, ${op} '${target}'`), { code });
const never = () => new Promise<never>(() => {});

function strike(life: Life, label: string): void {
  life.struck.push(label);
  if (life.merging) life.struckInMerge += 1;
}

/** Whether a failing fault counts this call: any rename, or with `under`, its own call in that part of the state folder. */
function aimed(life: Life, fault: DiskFault, op: Op, target: string, flags: string | undefined): boolean {
  if (!fault.under) return op === 'rename';
  if (op !== (fault.op ?? 'rename') || (op === 'open' && flags !== 'wx')) return false;
  const dir = fault.under === 'saves' ? path.join(life.dirs.state, 'saves') : life.dirs.state;
  return inside(dir, path.dirname(target));
}

/** The next try of a call that goes on failing, or null when this is no such try. */
function failAgain(life: Life, op: Op, target: string, flags: string | undefined): Error | null {
  const { failing } = life;
  if (!failing || failing.op !== op || (op === 'open' && flags !== 'wx')) return null;
  if (failing.at !== (failing.folder ? path.dirname(target) : target)) return null;
  failing.left -= 1;
  if (failing.left === 0) life.failing = null;
  return refusal(failing.code, op, target);
}

/** The failure of a call that fails, or null to make it. */
function failCall(life: Life, op: Op, target: string, flags: string | undefined): Error | null {
  const again = failAgain(life, op, target, flags);
  if (again) return again;
  const { fault } = life;
  if (fault?.mode !== 'fail' || !aimed(life, fault, op, target, flags)) return null;
  if (fault.after > 0) { fault.after -= 1; return null; }
  life.fault = null;
  strike(life, `fail ${op} ${kindOf(life.dirs, op, target, flags)}`);
  const { code = 'ENOSPC', times = 1, under } = fault;
  // temp files have new names each try, so an aimed fault stays with the folder
  if (times > 1) life.failing = { op, at: under ? path.dirname(target) : target, folder: Boolean(under), code, left: times - 1 };
  return refusal(code, op, target);
}

/** What becomes of a server's call: it is made, fails, or never settles. */
function meet<T>(op: Op, target: string, flags: string | undefined, make: () => Promise<T>): Promise<T> {
  const life = serving.getStore();
  if (!life || !(inside(life.dirs.library, target) || inside(life.dirs.state, target))) return make();
  if (life.dead) return never();
  const kind = kindOf(life.dirs, op, target, flags);
  // the sync report is written by a merge alone, before the server says it has merged
  if (kind === 'sync report') life.merging = true;
  const { fault } = life;
  if (fault?.mode === 'die') {
    if (fault.after > 0) { fault.after -= 1; return make(); }
    life.fault = null;
    life.dead = true;
    strike(life, `die ${op} ${kind}`);
    setImmediate(life.onDeath);
    return never();
  }
  const failure = failCall(life, op, target, flags);
  if (failure) return Promise.reject(failure);
  if (kind !== 'marker removal') return make();
  return make().then((out) => { life.merging = false; return out; });
}

const real = { open: fsp.open, rename: fsp.rename, unlink: fsp.unlink };
fsp.open = (file, flags, mode) => meet('open', String(file), typeof flags === 'string' ? flags : undefined, () => real.open(file, flags, mode));
fsp.rename = (from, to) => meet('rename', String(to), undefined, () => real.rename(from, to));
fsp.unlink = (file) => meet('unlink', String(file), undefined, () => real.unlink(file));
syncBuiltinESMExports();
