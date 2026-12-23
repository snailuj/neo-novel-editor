// What git's words say about who wrote a line: blame's porcelain, and the record of the
// commit that turned Markdown notes into HTML. That commit wrote every line of every page,
// so blame credits it with the lot; its record holds who each line belonged to before. The
// record is read for a line blame gives to that commit, and to no other: the file stays in
// the library, where a later commit holds it too and converted nothing. Pure, so the app
// and the command line share it whichever way they run git.

export interface BlameLine {
  /** The paragraph line as the chapter driver prints it. */
  html: string;
  commit: string;
  author: string;
  email: string;
  /** Seconds since the epoch. */
  time: number;
  who: 'author' | 'librarian' | 'uncommitted';
}

/** A line, and where it was and in which file when its commit wrote it. */
export type Traced = BlameLine & { origin: { file: string; line: number } };

const UNCOMMITTED = /^0{40}$/;

export function parseLinePorcelain(text: string, librarianEmail: string): Traced[] {
  const lines: Traced[] = [];
  let entry: Partial<BlameLine> = {};
  let origin = { file: '', line: 0 };
  for (const row of text.split('\n')) {
    if (row.startsWith('\t')) {
      const commit = entry.commit ?? '';
      const email = entry.email ?? '';
      const who = UNCOMMITTED.test(commit) ? 'uncommitted' : email === librarianEmail ? 'librarian' : 'author';
      lines.push({ html: row.slice(1), commit, origin, author: entry.author ?? '', email, time: entry.time ?? 0, who });
      entry = {};
    } else if (/^[0-9a-f]{40} /.test(row)) {
      entry.commit = row.slice(0, 40);
      origin = { file: '', line: Number(row.split(' ', 2)[1]) };
    } else if (row.startsWith('filename ')) {
      origin.file = row.slice(9);
    } else if (row.startsWith('author ')) {
      entry.author = row.slice(7);
    } else if (row.startsWith('author-mail ')) {
      entry.email = row.slice(12).replace(/^<|>$/g, '');
    } else if (row.startsWith('author-time ')) {
      entry.time = Number(row.slice(12));
    }
  }
  return lines;
}

/** One line of JSON for each page: {"path", "from", "owners": [[first line, last line, owner, ...], ...]}. */
export const RECORD = '_meta/infra/docs/ownership/html-conversion.jsonl';

/** Each page a commit converted: the file it came from, and the record's owners of its lines. */
export type ConvertedPages = Map<string, { from: string; owners: [first: number, last: number, owner: string][] }>;

/**
 * The pages one commit converted, from its record and the names in its parent
 * (`ls-tree -r -z --name-only`): each was not there before, and what it came from was.
 */
export function convertedPages(record: string, parentTree: string): ConvertedPages {
  const there = new Set(parentTree.split('\0'));
  const pages: ConvertedPages = new Map();
  for (const row of record.split('\n')) {
    if (!row.trim()) continue;
    const { path, from, owners } = JSON.parse(row) as { path: string; from: string; owners: [number, number, string][] };
    if (!there.has(path) && there.has(from)) pages.set(path, { from, owners });
  }
  return pages;
}

/** The owner the record gives a line of `file` that `commit` wrote; undefined when that commit did not convert it. */
export type Converted = (commit: string, file: string, line: number) => string | undefined;

export function converted(byCommit: ReadonlyMap<string, ConvertedPages>): Converted {
  return (commit, file, line) => byCommit.get(commit)?.get(file)?.owners.find(([first, last]) => first <= line && line <= last)?.[2];
}

/** Blame's lines, each that the librarian's converting commit wrote given back to whoever the record names. */
export function afterConversion(lines: readonly Traced[], owner: Converted): BlameLine[] {
  return lines.map(({ origin, ...l }) => {
    const named = l.who === 'librarian' ? owner(l.commit, origin.file, origin.line) : undefined;
    return named === undefined || named === 'librarian' ? l : { ...l, who: 'author' as const, author: named };
  });
}
