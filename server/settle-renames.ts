// Files that both sides of a merge renamed, or that one side renamed onto a name the other took.
//
// Git stops at both and leaves a mix of the two sides, so what each side has is read from its own
// commit here. A file keeps one name: the server's, as in any clash, unless the remote moved the
// page to where the server serves nothing. Then the file is as it was moved, and words that a device
// put in the page meanwhile stay on the devices as a copy.
//
// Git takes two files for one renamed when half their bytes are alike, so what it calls a file that
// both renamed may be two: a page that one side renamed, and a new one that the other side made from
// the same form after deleting it. The two are put together only where the result has every line of
// both. Otherwise the server's version stays, whole, and the remote's is copied.
import { GitError } from './history/runner.ts';
import { Unsettled, type Blob, type Clash, type Merge, type Placed } from './settle.ts';

/** One file with the name each side gave it, from the clone's top. `out` says that the remote moved it to where the server serves nothing. */
export interface Pair { from: string; here: string; there: string; out: boolean }

export interface Renames {
  pairs: Pair[];
  /** Names that a renamed file and another one both took, and the renamed file's old names. */
  taken: string[];
}

const RENAMED_TWICE = 'CONFLICT (rename/rename)';
const NAME_TAKEN = 'CONFLICT (rename involved in collision)';

/** The renames settled here. A file renamed twice where neither name is served has both files left as they are, by setAside. */
export function renamesIn({ kinds }: Merge, served: (name: string) => boolean): Renames {
  const pairs = kinds.filter(({ kind, paths }) => kind === RENAMED_TWICE && paths.length === 3).map(({ paths: [from, here, there] }) => ({ from, here, there, out: served(here) && !served(there) })).filter(({ here, there }) => served(here) || served(there));
  return { pairs, taken: [...new Set(kinds.filter(({ kind }) => kind === NAME_TAKEN).flatMap(({ paths }) => paths))] };
}

export interface RenameOptions {
  run(args: string[]): Promise<string>;
  served(name: string): boolean;
  /** What each side's commit holds at the names of the renames. */
  here: ReadonlyMap<string, Blob | undefined>; there: ReadonlyMap<string, Blob | undefined>;
  /** Where a copy of the remote's version of a file goes, and of the server's version of a page that the remote moved. */
  copyOf(name: string): string; movedOf(name: string): string;
}

export interface SettledRenames {
  files: Placed[]; gone: string[];
  /** Clashing files, and the copies of the remote's versions. */
  clashed: string[]; copies: string[];
  /** Copies of the server's versions of pages that the remote moved. */
  moved: string[];
}

/** What a clash leaves once the renames are taken out of it: the files that a side made at a name the other gave. */
export function withoutRenames(clashes: Clash[], { pairs, taken }: Renames, here: RenameOptions['here'], there: RenameOptions['there']): Clash[] {
  const names = new Set([...taken, ...pairs.flatMap((pair) => [pair.from, pair.here, pair.there])]);
  const made = pairs.flatMap((pair) => [pair.here, pair.there]).filter((name) => !taken.includes(name));
  return [
    ...clashes.filter((c) => !names.has(c.path) && (c.ours ?? c.theirs)),
    ...[...new Set(made)].map((name) => ({ path: name, ours: here.get(name), theirs: there.get(name) })).filter((c) => c.ours && c.theirs && c.ours.oid !== c.theirs.oid),
  ];
}

/** Whether `now` has every line of `was`, in order. */
async function holds(run: RenameOptions['run'], now: Blob, was: Blob): Promise<boolean> {
  if (now.oid === was.oid) return true;
  // The counts of lines added and taken away; for binary files, dashes.
  return /^\d+\t0\t/.test(await run(['diff', '--numstat', '--no-ext-diff', '--no-textconv', was.oid, now.oid]));
}

/** Both sides' changes to one file in one blob, or null where that has not every line of both. */
async function joined(run: RenameOptions['run'], mine: Blob, base: Blob, other: Blob): Promise<Blob | null> {
  if (await holds(run, mine, other)) return mine;
  let both: Blob;
  try {
    both = { mode: mine.mode, oid: (await run(['merge-file', '--object-id', mine.oid, base.oid, other.oid])).trim() };
  } catch (err) {
    // The exit code is the number of clashes, or 255 for files it cannot join, such as binary ones.
    if (err instanceof GitError && err.kind === 'exit') return null;
    throw err;
  }
  return await holds(run, both, mine) && await holds(run, both, other) ? both : null;
}

export async function settleRenames({ pairs, taken }: Renames, clashes: Clash[], { run, served, here, there, copyOf, movedOf }: RenameOptions): Promise<SettledRenames> {
  const out: SettledRenames = { files: [], gone: [], clashed: [], copies: [], moved: [] };
  /** Notes that `name` clashed and that `blob` is saved at `at`, one of the `list`. */
  const copy = (name: string, blob: Blob, list: string[], at: string) => {
    out.clashed.push(name);
    list.push(at);
    out.files.push({ oid: blob.oid, mode: '100644', at });
  };
  /** Takes the file away from a name it does not keep, unless both sides have a file there: then the server's own stays. */
  const leave = (name: string) => {
    const own = here.get(name);
    if (own && there.has(name)) out.files.push({ ...own, at: name });
    else out.gone.push(name);
  };
  const settlePair = async (pair: Pair) => {
    const [mine, other, base] = [here.get(pair.here), there.get(pair.there), clashes.find((c) => c.path === pair.from)?.base];
    if (!mine || !other || !base) throw new Unsettled(`git merge-tree names a rename that a side does not have: ${pair.from}`, [pair.from]);
    if (pair.out) {
      leave(pair.here);
      // Another file that the server has at that place stays, and the page is set aside like any that clashes with one.
      if (!here.has(pair.there)) out.files.push({ ...other, at: pair.there });
      if (!await holds(run, other, mine)) copy(pair.there, mine, out.moved, movedOf(pair.here));
      return;
    }
    const both = await joined(run, mine, base, other);
    leave(pair.there);
    out.files.push({ ...(both ?? mine), at: pair.here });
    if (!both) copy(served(pair.here) ? pair.here : pair.there, other, out.copies, copyOf(pair.there));
  };
  for (const pair of pairs) await settlePair(pair);
  for (const name of taken) {
    const [mine, other] = [here.get(name), there.get(name)];
    if (mine) out.files.push({ ...mine, at: name });
    else out.gone.push(name);
    if (other && other.oid !== mine?.oid) copy(name, other, out.copies, copyOf(name));
  }
  return out;
}
