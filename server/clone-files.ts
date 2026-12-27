// Files of the clone, named from its top as git names them: which of them a device may be told
// of by name, and which lie beyond a link, where the sync writes nothing.
import { Discreet } from './errors.ts';
import { onList } from './folders.ts';
import { linkOn } from './history/links.ts';
import { libraryNames, type LibraryRepo } from './history/pathspec.ts';

/** The file's library path, or undefined when it is outside the library or not on its list of folders: the only place that tells. */
export function listedPath(repo: LibraryRepo, name: string): string | undefined {
  const [rel] = libraryNames(repo, [name]);
  return rel !== undefined && onList(repo.folders, rel) ? rel : undefined;
}

/** Files the server does not serve, as a device is told of them. */
export const unnamed = (n: number, did = '') => `${n} ${n === 1 ? 'file' : 'files'} the server does not serve${did && ` ${did}`}, named in its log`;

/** Files as a device is told of them: the served ones by name (`as` gives another), the rest by their number. */
export function telling(repo: LibraryRepo, names: readonly string[], as = (name: string) => name): string {
  const served = names.filter((name) => listedPath(repo, name) !== undefined);
  return [...new Set(served.map(as)), ...(served.length < names.length ? [unnamed(names.length - served.length)] : [])].join(', ');
}

/**
 * Throws when a file about to be written or deleted is a link on the disk, or lies beyond one that
 * is not in `kept`, the links git keeps and takes away itself. Git for Windows writes through a junction.
 */
export function refuseLinks(repo: LibraryRepo, names: readonly string[], kept: ReadonlySet<string> = new Set()): void {
  const links = new Map(names.map((name) => [name, linkOn(repo.top, name)] as const).filter((pair): pair is [string, string] => pair[1] !== null && !kept.has(pair[1])));
  if (!links.size) return;
  const why = (what: string) => `a link is in the way of what the pull brings, so nothing is pulled until the link is taken away: ${what}`;
  throw new Discreet(why(telling(repo, [...links.keys()], (name) => links.get(name)!)), why([...new Set(links.values())].join(', ')));
}
