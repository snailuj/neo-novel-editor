// Which files of a vault are notes, which are attachments, and whose zone each is in.
// The rules of hoard's vault.py, over relative paths, so the reader on disk (vault-fs.ts)
// and a test apply the same ones.
import { withoutExtension } from './links.ts';
import { byCodePoint } from './py.ts';
import { type Layout, startsWithAny } from './scheme.ts';

export type Zone = 'librarian' | 'as-is' | 'infra';

/** A note as the checks receive it: its posix path relative to the vault, and its text. */
export type Note = readonly [relpath: string, text: string];

export function zoneOf(relpath: string, layout: Layout): Zone {
  if (startsWithAny(relpath, layout.librarianDirs)) return 'librarian';
  if (startsWithAny(relpath, layout.asIsDirs)) return 'as-is';
  return 'infra';
}

// A dot-directory is tooling, not vault: .git, .venv and the like carry READMEs and
// licences that would otherwise contest link keys with the vault's own notes. So does a
// folder of installed packages.
function inToolDirectory(relpath: string): boolean {
  return relpath.split('/').slice(0, -1).some((part) => part.startsWith('.') || part === 'node_modules');
}

/** Whether a file is the index page, under either extension: a converted library's is INDEX.html. */
export const isIndexPage = (relpath: string, layout: Layout): boolean =>
  /\.(?:md|html)$/.test(relpath) && withoutExtension(relpath) === withoutExtension(layout.indexPage);

// An HTML file is a note only where the librarian keeps notes: anywhere else, or in a
// folder whose name starts with _ (sources/_originals/, say), it is a saved web page or a
// tool's output.
function isHtmlNotePath(relpath: string, layout: Layout): boolean {
  if (!relpath.endsWith('.html')) return false;
  return isIndexPage(relpath, layout)
    || (startsWithAny(relpath, layout.librarianDirs) && !relpath.split('/').slice(0, -1).some((part) => part.startsWith('_')));
}

/** Whether a file is a note the checks read: Markdown or an HTML note, outside tools' folders and skip dirs. */
export function includeNote(relpath: string, layout: Layout): boolean {
  return (relpath.endsWith('.md') || isHtmlNotePath(relpath, layout))
    && !inToolDirectory(relpath) && !startsWithAny(relpath, layout.skipDirs);
}

/**
 * Whether a file is an attachment: a file in the librarian zones that is no note. Obsidian
 * resolves `[[Outline.canvas]]` by its full name, so these are link keys too; nothing
 * reads their bytes.
 */
export function includeAttachment(relpath: string, layout: Layout): boolean {
  const name = relpath.slice(relpath.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  const suffix = dot > 0 ? name.slice(dot) : '';
  return suffix !== '.md' && !isHtmlNotePath(relpath, layout) && !name.startsWith('.') && !inToolDirectory(relpath)
    && startsWithAny(relpath, layout.librarianDirs) && !startsWithAny(relpath, layout.skipDirs);
}

/**
 * The order hoard's walk visits files in: `sorted()` over paths, which compares them
 * part by part, so `a/x` comes before `a-b/x` although `-` sorts before `/`.
 */
export function byPathParts(a: string, b: string): number {
  const x = a.split('/');
  const y = b.split('/');
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = byCodePoint(x[i]!, y[i]!);
    if (d !== 0) return d;
  }
  return x.length - y.length;
}
