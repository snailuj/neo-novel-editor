// The vault on disk, read the way hoard's vault.py reads it, for the command line. Every
// check is pure over what this returns, and every file a command writes is written here,
// so that none lands outside the library.
import { createHash } from 'node:crypto';
import {
  appendFileSync, chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync,
  statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { noteMarkdown } from './html-note.ts';
import { getLogger } from './log.ts';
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

/**
 * Writes a file of the library whole or not at all: a run that is cut short leaves the old one.
 * Under holdingVault it first looks that the file is still as the command read it.
 */
export function writeAtomic(root: string, rel: string, text: string, name?: string): void {
  const pending = prepareWrite(root, rel, text, rel, name);
  try {
    // the last look: nothing but the rename stands between it and the file
    stillAsRead(root, rel);
    pending.commit();
  } catch (err) {
    pending.discard();
    throw err;
  }
  seen?.set(inVault(root, rel), Buffer.from(text));
}

// ---- a command that writes over nothing it has not read -------------------------------------

const log = getLogger('librarian.vault');

/** A file that is no longer as the running command read it: someone saved it since. */
export class ChangedMeanwhile extends Error {
  override name = 'ChangedMeanwhile';
  readonly rel: string;

  constructor(rel: string) {
    super(`${rel} changed since it was read`);
    this.rel = rel;
  }
}

/** Another command has the library and has not let go of it. */
export class VaultBusy extends Error {
  override name = 'VaultBusy';
}

/** What the running command has read, by where each file really is: its bytes, or null for no file. */
let seen: Map<string, Buffer | null> | null = null;

function bytesAt(file: string): Buffer | null {
  try {
    return readFileSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** A file of the library as readExact gives it, or null for none; remembered for a write over it. */
export function readHeld(root: string, rel: string): string | null {
  const file = inVault(root, rel);
  const bytes = bytesAt(file);
  seen?.set(file, bytes);
  return bytes && UTF8.decode(bytes);
}

/** Throws ChangedMeanwhile where a file is not as it was read; one never read must not be there. */
function stillAsRead(root: string, rel: string): void {
  if (!seen) return;
  const file = inVault(root, rel);
  const [was, now] = [seen.get(file) ?? null, bytesAt(file)];
  if (was === null || now === null ? was !== now : !now.equals(was)) throw new ChangedMeanwhile(rel);
}

/** The lock of the library at `root`: in the temp folder, by the library's real path, so never among its notes. */
export const lockFileOf = (root: string): string =>
  path.join(tmpdir(), `neo-librarian-${createHash('sha256').update(realOf(path.resolve(root))).digest('hex').slice(0, 24)}.lock`);

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Whether a lock's holder is gone. No process finds a lock it holds, so its own number is a leftover too. */
function abandoned(lock: string): boolean {
  const text = bytesAt(lock);
  if (text === null) return false;
  const pid = Number(text.toString());
  return !(pid > 0 && pid !== process.pid && running(pid));
}

/** Makes the lock, whole at once and with this process's number in it; false where there is one. */
function take(lock: string): boolean {
  const mine = `${lock}.${process.pid}`;
  writeFileSync(mine, String(process.pid));
  try {
    linkSync(mine, lock);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  } finally {
    rmSync(mine, { force: true });
  }
}

/** Clears a dead holder's lock, one process at a time, so that a lock just taken is never cleared. */
function clearDead(lock: string): void {
  const breaking = `${lock}.break`;
  if (!take(breaking)) {
    if (abandoned(breaking)) rmSync(breaking, { force: true });
    return;
  }
  try {
    if (abandoned(lock)) rmSync(lock, { force: true });
  } finally {
    rmSync(breaking, { force: true });
  }
}

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Takes the library, waiting up to `wait` ms for another command; returns what lets it go. */
function lockVault(root: string, wait: number): () => void {
  const lock = lockFileOf(root);
  const until = performance.now() + wait;
  while (!take(lock)) {
    if (abandoned(lock)) clearDead(lock);
    if (performance.now() > until) {
      throw new VaultBusy(`Another command holds this library and has not let go in ${wait / 1000}s; if none is running, delete ${lock}`);
    }
    pause(15);
  }
  return () => rmSync(lock, { force: true });
}

export const TRIES = 5;

/**
 * Runs `work` with the library held against other commands. What it reads with readHeld is
 * looked at again before writeAtomic replaces it, and a file saved meanwhile runs the work
 * again from the start, TRIES times at most.
 */
export function holdingVault<T>(root: string, work: () => T, wait = 60_000): T {
  const release = lockVault(root, wait);
  try {
    for (let n = 1; ; n++) {
      seen = new Map();
      try {
        return work();
      } catch (err) {
        if (!(err instanceof ChangedMeanwhile) || n === TRIES) throw err;
        log.info(`${err.message}: reading again (try ${n + 1} of ${TRIES})`);
      }
    }
  } finally {
    seen = null;
    release();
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
