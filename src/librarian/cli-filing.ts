// Carrying out the filing `inbox file` planned, and finishing or undoing one that stopped.
// What is to be done is written down before the first change. A step that fails puts
// everything back; a run that is killed leaves the writing-down, and running the command
// again takes it up. Nothing is committed.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { LITERAL, git } from './cli-git.ts';
import { recordTime } from './cli-manifest.ts';
import type { Context } from './command.ts';
import { type Plan, Refused } from './inbox/filer.ts';
import { getLogger } from './log.ts';
import * as mf from './manifest.ts';
import { discardWrite, inVault, prepareWrite, readExact, writeAtomic } from './vault-fs.ts';

const log = getLogger('librarian.inbox');

export const DERIVED = '_meta/infra/derived/';
const FILED_COPIES = `${DERIVED}ambient/filed`;
/** The filing under way, or cut short. */
const UNDER_WAY = `${DERIVED}ambient/filing.json`;

interface Page {
  rel: string;
  before: string;
  after: string;
}

export interface Filing {
  path: string;
  dest: string;
  /** --fields as it was given, so the command can be run again. */
  fields: string;
  /** Where the note as it was is kept. */
  copy: string;
  /** The new page first, then each page whose links to the note are corrected. */
  pages: Page[];
  record: mf.ManifestRecordV1;
  manifestBefore: string | null;
  /** What git's index held of each file the filing stages, to put back. */
  index: [rel: string, entry: string | null][];
  /** What the command says of the plan. */
  said: Record<string, unknown>;
}

const readIf = (root: string, rel: string) => (existsSync(path.join(root, rel)) ? readExact(path.join(root, rel)) : null);
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const linkersOf = (filing: Filing) => filing.pages.slice(1).map((p) => p.rel);
const stagedBy = (context: Context, filing: Filing) => [...new Set([filing.path, filing.dest, context.layout.manifestPath, ...linkersOf(filing)])].sort();
/** The manifest's text with the filing's record on a line of its own. */
const withRecord = (before: string | null, filing: Filing) => `${before ?? ''}${before && !before.endsWith('\n') ? '\n' : ''}${mf.serialiseRecord(filing.record)}`;

/**
 * The name a file of this filing waits under before it is put in place. What the journal holds
 * settles it, so a later run knows which temporary files are this filing's.
 */
function tempName({ record, pages }: Filing, rel: string): string {
  const at = pages.findIndex((page) => page.rel === rel);
  return `.write-${record.src_sha256!.slice(0, 12)}-${at < 0 ? pages.length : at}.tmp`;
}

/** Removes what a killed run of this filing left waiting. No other temporary file is its to delete. */
function sweep({ root, layout }: Context, filing: Filing): void {
  for (const rel of [...filing.pages.map((page) => page.rel), layout.manifestPath]) {
    if (discardWrite(root, rel, tempName(filing, rel))) log.info(`${rel}: removed the temporary file a killed run left beside it`);
  }
}

function indexEntries(root: string, files: readonly string[]): Filing['index'] {
  const held = new Map(git(root, 'ls-files', '-s', '-z', '--', ...files).split('\0').filter(Boolean).map((line) => {
    const [meta, rel] = line.split('\t') as [string, string];
    return [rel, meta.split(' ').slice(0, 2).join(',')];
  }));
  return files.map((rel) => [rel, held.get(rel) ?? null]);
}

/** Keeps a copy of the note and writes down what the plan is to do, before any of it is done. */
export function drawUp(context: Context, plan: Plan, fix: boolean, fields: string): Filing {
  const { root, layout } = context;
  const { path: rel, dest, text, readdressed, ...said } = plan;
  const copy = `${FILED_COPIES}/${plan.src_sha256}.html`;
  mkdirSync(inVault(root, FILED_COPIES), { recursive: true });
  copyFileSync(path.join(root, rel), inVault(root, copy));
  const fixed = fix ? [...readdressed.keys()] : [];
  // with the addresses fixed, what is left to relink is typed [[links]] to the old name
  const left = fix ? plan.relink_needed.filter((p) => readdressed.get(p)?.typed !== false) : plan.relink_needed;
  const filing: Filing = {
    path: rel, dest, fields, copy,
    pages: [
      { rel: dest, before: readExact(path.join(root, rel)), after: text },
      ...fixed.map((page) => ({ rel: page, before: readExact(path.join(root, page)), after: readdressed.get(page)!.text })),
    ],
    record: {
      src: rel, dest, method: 'verbatim', src_sha256: plan.src_sha256, ingested_at: recordTime(new Date()), file_sha256: sha256(text),
    },
    manifestBefore: readIf(root, layout.manifestPath),
    index: indexEntries(root, [rel, dest, layout.manifestPath, ...fixed]),
    said: { path: rel, dest, ...said, relink_needed: left },
  };
  writeAtomic(root, UNDER_WAY, JSON.stringify(filing));
  return filing;
}

/** The filing that was cut short, or null. */
export function cutShort(root: string): Filing | null {
  const text = readIf(root, UNDER_WAY);
  return text === null ? null : JSON.parse(text) as Filing;
}

const quoted = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;

/** The command that takes a filing up again. */
export function commandFor(filing: Filing): string {
  const fix = filing.pages.length > 1 ? ' --fix-links' : '';
  return `librarian inbox file --path ${quoted(filing.path)} --dest ${quoted(filing.dest)} --fields ${quoted(filing.fields)}${fix}`;
}

/** The refusal of a filing that can no longer be finished, with the steps that start it again. */
function stuck(context: Context, filing: Filing, what: string): Refused {
  const { path: rel, dest, copy } = filing;
  return new Refused(`the filing of ${rel} to ${dest} was cut short, and ${what}. Nothing more is written. To start it again: `
    + 'copy any words you want to keep to a place outside the library; '
    + `run \`git ${LITERAL} restore --source=HEAD --staged --worktree -- ${[rel, ...linkersOf(filing)].map(quoted).join(' ')}\` `
    + `and \`git ${LITERAL} rm -q -f --cached --ignore-unmatch -- ${quoted(dest)}\`; delete ${dest} if it is there, and ${UNDER_WAY}; `
    + `remove the line naming ${dest} from ${context.layout.manifestPath} if there is one; then file the note again. `
    + `The note as it was is in ${copy}.`);
}

interface Todo {
  move: boolean;
  writes: [rel: string, text: string][];
  stage: string[];
}

/** What is still to do, judged from the disk; throws where a file is neither as it was nor as it was to be. */
function remaining(context: Context, filing: Filing): Todo {
  const { root, layout } = context;
  const { path: rel, dest, record } = filing;
  const here = existsSync(path.join(root, rel));
  if (here === existsSync(path.join(root, dest))) throw stuck(context, filing, `${here ? 'both' : 'neither of'} ${rel} and ${dest} ${here ? 'are' : 'is'} there`);
  const manifest = readIf(root, layout.manifestPath);
  const recorded = mf.alreadyIngested(mf.parseManifest(manifest ?? ''), rel, record.src_sha256!);
  const now = (page: Page) => readIf(root, here && page.rel === dest ? rel : page.rel);
  if (recorded) {
    // the record is written last, so the pages are done: what has changed since is another's
    if (here) throw stuck(context, filing, `${layout.manifestPath} records it, but ${rel} is still there`);
    const stage = filing.pages.filter((page) => now(page) === page.after).map((page) => page.rel);
    for (const page of filing.pages) if (!stage.includes(page.rel)) log.warning(`${page.rel}: changed since it was filed, so it is not staged`);
    return { move: false, writes: [], stage: [...stage, layout.manifestPath] };
  }
  const writes: Todo['writes'] = [];
  for (const page of filing.pages) {
    const found = now(page);
    if (found === page.after) continue;
    if (found !== page.before) throw stuck(context, filing, `${here && page.rel === dest ? rel : page.rel} has changed since`);
    writes.push([page.rel, page.after]);
  }
  writes.push([layout.manifestPath, withRecord(manifest, filing)]);
  return { move: here, writes, stage: [...filing.pages.map((p) => p.rel), layout.manifestPath] };
}

/** Every new text is on the disk before the note moves, so what is left to fail after it is small. */
function perform({ root }: Context, filing: Filing, { move, writes, stage }: Todo): void {
  const { path: rel, dest } = filing;
  const ready: ReturnType<typeof prepareWrite>[] = [];
  try {
    // the new page takes the mode of the note it was
    for (const [at, text] of writes) ready.push(prepareWrite(root, at, text, at === dest && move ? rel : at, tempName(filing, at)));
    if (move) git(root, 'mv', '--', rel, dest);
    for (const write of ready) write.commit();
    // a run killed between the move and git's note of it leaves the old name in the index
    git(root, 'rm', '-q', '--cached', '--ignore-unmatch', '--', rel);
    git(root, 'add', '--', ...stage);
  } catch (err) {
    for (const write of ready) write.discard();
    throw err;
  }
}

/** Puts the note, the pages, the manifest and git's index back as they stood when the filing began. */
function putBack(context: Context, filing: Filing): void {
  const { root, layout } = context;
  const { path: rel, dest, pages, manifestBefore } = filing;
  const restore = (at: string, text: string) => writeAtomic(root, at, text, tempName(filing, at));
  // the record first: a rerun takes a filing that has its record for one that was finished
  if (readIf(root, layout.manifestPath) === withRecord(manifestBefore, filing)) {
    if (manifestBefore === null) rmSync(path.join(root, layout.manifestPath));
    else restore(layout.manifestPath, manifestBefore);
  }
  for (const page of pages.slice(1)) if (readIf(root, page.rel) === page.after) restore(page.rel, page.before);
  if (!existsSync(path.join(root, rel)) && existsSync(path.join(root, dest))) {
    if (readIf(root, dest) === pages[0]!.after) restore(dest, pages[0]!.before);
    renameSync(path.join(root, dest), path.join(root, rel));
  }
  const now = new Map(indexEntries(root, filing.index.map(([at]) => at)));
  for (const [at, entry] of filing.index) {
    if (now.get(at) === entry) continue;
    if (entry === null) git(root, 'update-index', '--force-remove', '--', at);
    else git(root, 'update-index', '--add', '--cacheinfo', `${entry},${at}`);
  }
  rmSync(path.join(root, UNDER_WAY));
}

/** The error of a step that failed, after putting back what was done. */
function failed(context: Context, filing: Filing, err: Error): Error {
  try {
    putBack(context, filing);
  } catch (again) {
    return new Error(`the filing of ${filing.path} failed (${err.message}), and so did undoing it (${(again as Error).message}); `
      + `run \`${commandFor(filing)}\` to finish it`, { cause: err });
  }
  return new Error(`the filing of ${filing.path} failed and was undone, so nothing has moved: ${err.message}`, { cause: err });
}

/** Whether git pairs the move: the commit gate judges a paired move byte for byte, and never compares an add. */
function pairsMove(root: string, rel: string, dest: string): boolean {
  const fields = git(root, 'diff', '--cached', '--name-status', '-z', '-M', '-l0').split('\0');
  return fields.some((f, i) => f.startsWith('R') && fields[i + 1] === rel && fields[i + 2] === dest);
}

/** Does what is left of a filing and returns what to say of it. Running it twice does it once. */
export function carryOut(context: Context, filing: Filing): Record<string, unknown> {
  const { root } = context;
  // first, since a filing that can no longer be finished is started again without its journal
  sweep(context, filing);
  const todo = remaining(context, filing);
  try {
    perform(context, filing, todo);
  } catch (err) {
    throw failed(context, filing, err as Error);
  }
  rmSync(path.join(root, UNDER_WAY));
  log.info(`filed ${filing.path} -> ${filing.dest}`);
  const fixed = linkersOf(filing);
  return {
    ...filing.said, gate_sees_move: pairsMove(root, filing.path, filing.dest), src_copy: filing.copy, recorded: true,
    staged: stagedBy(context, filing), ...(filing.pages.length > 1 ? { links_fixed: fixed } : {}),
  };
}
