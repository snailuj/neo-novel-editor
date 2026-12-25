// Hoard keeps a log of what its librarian does and refuses a librarian commit with no line of
// it. A line is a file of its own under _meta/log.d/, which hoard later folds into
// _meta/LOG.md, so the server writes one per librarian commit and commits it with the edit.
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { linkOn } from './links.ts';
import type { Git } from './runner.ts';

const FOLDER = '_meta/log.d';
/** Files the server made: hoard's own names, with `neo-` before the operation. */
const OURS = /^\d{4}-\d\d-\d\dT\d{6}Z-neo-[a-z]+-[0-9a-f]{6}\.md$/;
/** How many paths a line names, as hoard's own do; the rest are counted. */
const SHOWN = 8;

export interface LogEntry {
  /** What was done, in one lowercase word: `edit`, `ripple`. */
  operation: string;
  /** One line on it. */
  text: string;
}

/** The link that leads to the log's folder, or null. git takes no line from beyond one, and that may lie outside the clone. */
export const linkedLog = (top: string): string | null => linkOn(top, FOLDER);

/** Whether the clone keeps hoard's log where a line can be written. */
export const keepsLog = (top: string): boolean => linkedLog(top) === null && (existsSync(path.join(top, '_meta', 'LOG.md')) || existsSync(path.join(top, ...FOLDER.split('/'))));

const spec = (rel: string) => `:(top,literal)${rel}`;

/** One line of hoard's log. `paths` are relative to the clone's top; NEO's own files are left out where a page is named. */
function lineOf({ operation, text }: LogEntry, paths: readonly string[], now: Date): string {
  const pages = paths.filter((p) => !/(?:^|\/)\.neo\//.test(p));
  const named = pages.length ? pages : paths;
  const more = named.length > SHOWN ? ` and ${named.length - SHOWN} more` : '';
  const fields = [`${now.toISOString().slice(0, 19)}Z`, operation, named.slice(0, SHOWN).join(', ') + more, text];
  return `- ${fields.join(' · ').replace(/\p{Cc}+/gu, ' ')}\n`;
}

/** The line for a commit of `paths`, and where it goes from the clone's top. */
export function newLine(entry: LogEntry, paths: readonly string[], now = new Date()): { rel: string; text: string } {
  const stamp = now.toISOString().slice(0, 19).replaceAll(':', '');
  return { rel: `${FOLDER}/${stamp}Z-neo-${entry.operation}-${randomBytes(3).toString('hex')}.md`, text: lineOf(entry, paths, now) };
}

/** Writes a line for a commit of `paths`, stages it, and returns its path from the clone's top. */
export async function stageLine(git: Git, top: string, entry: LogEntry, paths: readonly string[]): Promise<string> {
  const { rel, text } = newLine(entry, paths);
  const file = path.join(top, ...rel.split('/'));
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text, { flag: 'wx' });
  await git.run(top, ['add', '-f', '--', spec(rel)]);
  return rel;
}

/** Takes the lines at `rels` out of the index and the work tree, but for any that HEAD holds. */
export async function dropLines(git: Git, top: string, rels: readonly string[]): Promise<string[]> {
  if (!rels.length) return [];
  await git.run(top, ['reset', '-q', '--', ...rels.map(spec)]);
  const { stdout } = await git.run(top, ['ls-files', '-z', '--', ...rels.map(spec)]);
  const committed = new Set(stdout.split('\0'));
  const dropped = rels.filter((rel) => !committed.has(rel));
  for (const rel of dropped) await rm(path.join(top, ...rel.split('/')), { force: true });
  return dropped;
}

/** Drops the lines a crash left between writing them and their commit. */
export async function dropLeftLines(git: Git, top: string): Promise<string[]> {
  if (!keepsLog(top) || !existsSync(path.join(top, ...FOLDER.split('/')))) return [];
  const ours = (await readdir(path.join(top, ...FOLDER.split('/')))).filter((name) => OURS.test(name)).map((name) => `${FOLDER}/${name}`);
  if (!ours.length) return [];
  // Committed lines gather until hoard folds them, so only the others are named to git.
  const { stdout } = await git.run(top, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--', spec(`${FOLDER}/`)]);
  const uncommitted = new Set(stdout.split('\0').filter(Boolean).map((entry) => entry.slice(3)));
  return dropLines(git, top, ours.filter((rel) => uncommitted.has(rel)));
}
