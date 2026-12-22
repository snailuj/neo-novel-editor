// The server's disk under faults. `rename`, `open` and `unlink` of node:fs/promises are wrapped
// once for the process; a call is touched only when a server's own code made it (the async
// context says which server) on a path in that server's library or state folder. A fault either
// fails the next nth rename, or ends the server at its nth call: that call and every later one
// of the same server never settles.
import { AsyncLocalStorage } from 'node:async_hooks';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

export type Op = 'open' | 'rename' | 'unlink';
export interface Dirs { library: string; state: string }

export interface DiskFault {
  mode: 'fail' | 'die';
  /** How many calls pass before the one struck: renames for `fail`, any call for `die`. */
  after: number;
  code?: 'ENOSPC' | 'EPERM';
  /** How many tries of the struck rename fail, as the server retries an EPERM. */
  times?: number;
}

/** One server's run. */
export interface Life {
  dirs: Dirs;
  fault: DiskFault | null;
  /** The rename that goes on failing. */
  failing: { to: string; code: string; left: number } | null;
  dead: boolean;
  /** What was struck: the mode, the call and the kind of file. */
  struck: string[];
  onDeath: () => void;
}

export const newLife = (dirs: Dirs, onDeath: () => void = () => {}): Life => ({ dirs, fault: null, failing: null, dead: false, struck: [], onDeath });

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
  if (rel === 'merge-pending.json') return op === 'unlink' ? 'marker removal' : 'marker';
  if (rel === 'state.json') return 'state.json';
  return rel.startsWith('merges/') ? 'merge record' : 'other state file';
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

/** The failure of a rename that fails, or null to make the call. */
function failRename(life: Life, to: string): Error | null {
  const { fault } = life;
  if (life.failing?.to === to) {
    life.failing.left -= 1;
    const { code } = life.failing;
    if (life.failing.left === 0) life.failing = null;
    return refusal(code, 'rename', to);
  }
  if (fault?.mode !== 'fail') return null;
  if (fault.after > 0) { fault.after -= 1; return null; }
  life.fault = null;
  life.struck.push(`fail rename ${kindOf(life.dirs, 'rename', to)}`);
  const code = fault.code ?? 'ENOSPC';
  if ((fault.times ?? 1) > 1) life.failing = { to, code, left: fault.times! - 1 };
  return refusal(code, 'rename', to);
}

/** What becomes of a server's call: it is made, fails, or never settles. */
function meet<T>(op: Op, target: string, flags: string | undefined, make: () => Promise<T>): Promise<T> {
  const life = serving.getStore();
  if (!life || !(inside(life.dirs.library, target) || inside(life.dirs.state, target))) return make();
  if (life.dead) return never();
  const { fault } = life;
  if (fault?.mode === 'die') {
    if (fault.after > 0) { fault.after -= 1; return make(); }
    life.fault = null;
    life.dead = true;
    life.struck.push(`die ${op} ${kindOf(life.dirs, op, target, flags)}`);
    setImmediate(life.onDeath);
    return never();
  }
  const failure = op === 'rename' ? failRename(life, target) : null;
  return failure ? Promise.reject(failure) : make();
}

const real = { open: fsp.open, rename: fsp.rename, unlink: fsp.unlink };
fsp.open = (file, flags, mode) => meet('open', String(file), typeof flags === 'string' ? flags : undefined, () => real.open(file, flags, mode));
fsp.rename = (from, to) => meet('rename', String(to), undefined, () => real.rename(from, to));
fsp.unlink = (file) => meet('unlink', String(file), undefined, () => real.unlink(file));
syncBuiltinESMExports();
