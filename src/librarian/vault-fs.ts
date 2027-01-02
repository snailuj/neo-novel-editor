// The vault on disk, read the way hoard's vault.py reads it, for the command line. Every
// check is pure over what this returns, and every file a command writes is written here,
// so that none lands outside the library.
import {
  appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { noteMarkdown } from './html-note.ts';
import { type Layout } from './scheme.ts';
import { type Note, byPathParts, includeAttachment, includeNote } from './vault.ts';

// Python's 'utf-8' codec: a malformed byte is an error, and a byte-order mark is kept.
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Bytes as Python's read_text() returns them: UTF-8, through universal newlines. */
export function decodeText(bytes: Uint8Array): string {
  return UTF8.decode(bytes).replace(/\r\n?/g, '\n');
}

/** A note as the checks read it: Markdown as it is, an HTML note as the Markdown it stands for. */
function readNote(file: string): string {
  const text = readText(file);
  return file.endsWith('.html') ? noteMarkdown(text) : text;
}

export function readText(file: string): string {
  return decodeText(readFileSync(file));
}

/** The whole operation log: the log file, then every line still waiting in a file of its own. */
export function readLog(root: string, layout: Layout): string {
  const dir = path.join(root, layout.logDir);
  const waiting = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.md')).sort() : [];
  return [path.join(root, layout.logPath), ...waiting.map((name) => path.join(dir, name))]
    .filter((file) => existsSync(file)).map(readText).join('\n');
}

/** A file's text exactly as it is, line ends included, for one that is to be written back. */
export function readExact(file: string): string {
  return UTF8.decode(readFileSync(file));
}

/** A write that would land outside the library. */
export class OutsideVault extends Error {
  override name = 'OutsideVault';
}

/** Where a path really is, or would be once made: every link on the way followed, one that leads nowhere too. */
function realOf(file: string): string {
  try {
    return realpathSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const up = realOf(path.dirname(file));
  return lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ? realOf(path.resolve(up, readlinkSync(file))) : path.join(up, path.basename(file));
}

/** The file a write of `rel` lands in. Throws OutsideVault where a linked folder or file leads it out of the library. */
export function inVault(root: string, rel: string): string {
  const real = realOf(path.resolve(root, rel));
  const from = path.relative(realOf(root), real);
  if (!from || from === '..' || from.startsWith(`..${path.sep}`) || path.isAbsolute(from)) {
    throw new OutsideVault(`${rel} leads out of the library, to ${real}: replace the link on its way with a real folder or file, or name a path inside the library`);
  }
  return real;
}

/** Whether `rel` goes through no link at all, itself included: git stages a link, never what is behind it. */
export const isUnlinked = (root: string, rel: string) => inVault(root, rel) === path.join(realOf(root), rel);

let written = 0;

/** Where a write of `rel` under the temporary name `name` waits. */
const besideOf = (root: string, rel: string, name: string) => path.join(path.dirname(inVault(root, rel)), name);

/**
 * A file's new text, on the disk beside it and not yet in its place. A link is followed, so
 * it stays a link, and the file keeps its mode (that of `modeOf`). The temporary name is short, so that a long
 * file name never makes it too long; a caller that is to clear up after a killed run names it.
 */
export function prepareWrite(
  root: string, rel: string, text: string, modeOf = rel, name = `.write-${process.pid}-${written++}.tmp`,
): { commit(): void; discard(): void } {
  const file = inVault(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  const held = statSync(inVault(root, modeOf), { throwIfNoEntry: false });
  const beside = besideOf(root, rel, name);
  const discard = () => rmSync(beside, { force: true });
  try {
    writeFileSync(beside, text);
    if (held) chmodSync(beside, held.mode & 0o7777);
  } catch (err) {
    discard();
    throw err;
  }
  return { commit: () => renameSync(beside, file), discard };
}

/** Removes the temporary file a killed write of `rel` left under `name`; says whether there was one. */
export function discardWrite(root: string, rel: string, name: string): boolean {
  const beside = besideOf(root, rel, name);
  const found = existsSync(beside);
  rmSync(beside, { force: true });
  return found;
}

/** Writes a file of the library whole or not at all: a run that is cut short leaves the old one. */
export function writeAtomic(root: string, rel: string, text: string, name?: string): void {
  const pending = prepareWrite(root, rel, text, rel, name);
  try {
    pending.commit();
  } catch (err) {
    pending.discard();
    throw err;
  }
}

/** Adds to the end of a file of the library, in one write. */
export function appendVault(root: string, rel: string, text: string): void {
  const file = inVault(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, text);
}

// Every file below root, as posix relpaths. Like rglob, a symlink to a folder is not
// followed and is not a file; a symlink to a file is one.
export function walk(root: string, rel = ''): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...walk(root, child));
    else if (entry.isFile()) found.push(child);
    else if (entry.isSymbolicLink() && isFile(path.join(root, child))) found.push(child);
  }
  return found;
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    // A dangling symlink is no file, as Path.is_dir() and read_text() see it.
    return false;
  }
}

/** The notes (relpath and text) and attachment relpaths of a vault, in the walk's order. */
export function readVault(root: string, layout: Layout): { notes: Note[]; attachments: string[] } {
  const files = walk(root).sort(byPathParts);
  return {
    notes: files.filter((rel) => includeNote(rel, layout)).map((rel) => [rel, readNote(path.join(root, rel))] as const),
    attachments: files.filter((rel) => includeAttachment(rel, layout)),
  };
}
