// lint's --librarian: whose each line of a page is, asked of git blame. A line any other
// address committed is the author's, once the conversion record has had its say, and an
// uncommitted line has nobody's protection. `> [!human]` markers protect as well. A git
// failure is an error: falling back to the markers alone would report the author's lines.
import path from 'node:path';
import { afterConversion, converted, type ConvertedPages, convertedPages, parseLinePorcelain, RECORD, type Traced } from './blame-text.ts';
import { git } from './cli-git.ts';
import { bodyOffset, split } from './frontmatter.ts';
import { noteSources } from './html-note.ts';
import { getLogger } from './log.ts';
import { splitlines } from './py.ts';
import { humanSpanLines } from './spans.ts';
import { decodeText, readExact } from './vault-fs.ts';

const log = getLogger('librarian.lint');

/** For each line of a file as the librarian decodes it (from 0), the line git counts it in (from 1). */
function gitLines(raw: string): number[] {
  // git ends a line at LF alone; the reader also ends one at a lone CR
  return raw.split('\n').flatMap((line, i) => line.replace(/\r$/, '').split('\r').map(() => i + 1));
}

/** For each line the lint counts in a note (from 0), the lines git counts in its file that hold its words. */
function fileLines(raw: string, relpath: string, text: string): number[][] {
  const counted = gitLines(raw);
  const sources = relpath.endsWith('.html') ? noteSources(decodeText(Buffer.from(raw))).lines : null;
  const head = bodyOffset(text);
  return text.split('\n').flatMap((line, i) => {
    const [first, last] = sources?.[i] ?? [i, i];
    const held = counted.slice(first, last + 1);
    // the lint also ends a body line at U+2028 and its like
    return Array<number[]>(i < head ? 1 : splitlines(`${line}\n`).length).fill(held);
  });
}

/** The lines git blame and the record give the author, of a note's lines as the lint counts them. */
function authorLines(raw: string, relpath: string, text: string, blamed: readonly { who: string }[]): number[] {
  return fileLines(raw, relpath, text).flatMap((held, i) => {
    const owners = held.map((n) => blamed[n - 1]?.who);
    // a passage written over several lines is one passage, unless part of it is nobody's yet
    return owners.includes('author') && !owners.includes('uncommitted') ? [i + 1] : [];
  });
}

/** The record of each commit that wrote it, read when a blame first names that commit. */
function conversions(root: string): (lines: readonly Traced[]) => ReturnType<typeof converted> {
  let wrote: Set<string> | undefined;
  const read = new Map<string, ConvertedPages>();
  return (lines) => {
    wrote ??= new Set(git(root, 'log', '--format=%H', '--', RECORD).split('\n'));
    for (const { commit } of lines) {
      if (!wrote.has(commit) || read.has(commit)) continue;
      read.set(commit, convertedPages(git(root, 'show', `${commit}:${RECORD}`),
        git(root, 'ls-tree', '-r', '-z', '--name-only', `${commit}^`)));
    }
    return converted(read);
  };
}

/**
 * The author's lines of a page, whole-file lines from 1, for checkVault's `protectedLines`;
 * undefined with no librarian named, which leaves the markers to decide.
 */
export function blameOwnership(root: string, librarian: string | undefined): ((relpath: string, text: string) => Set<number>) | undefined {
  if (librarian === undefined) return undefined;
  if (!librarian) throw new Error("--librarian needs an email address: the librarian's");
  // as in the app: a folder inside a bigger repository has no history of its own
  if (git(root, 'rev-parse', '--show-prefix').trim()) throw new Error(`${root} is not the top of its git repository`);
  const tracked = new Set(git(root, 'ls-files', '-z').split('\0'));
  const record = conversions(root);
  return (relpath, text) => {
    const offset = bodyOffset(text);
    const marked = [...humanSpanLines(split(text).body)].map((n) => n + offset);
    if (!tracked.has(relpath)) return new Set(marked);
    log.info(`lint: blame ${relpath}`);
    // no textconv: the lint reads the file, so blame counts the file's own lines
    const blamed = parseLinePorcelain(git(root, 'blame', '--line-porcelain', '--no-textconv', '--', relpath), librarian);
    const owned = afterConversion(blamed, record(blamed));
    return new Set([...marked, ...authorLines(readExact(path.join(root, relpath)), relpath, text, owned)]);
  };
}
