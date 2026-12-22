// `inbox status`, `inbox facts`, `inbox decide`, `inbox file` and `ambient tick`: hoard's
// arguments, exit codes and JSON over the pure modules of inbox/. Here are the disk, the
// clock and git. `file` stages what it did and never commits; cli-filing.ts carries it out.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { type Filing, DERIVED, carryOut, commandFor, cutShort, drawUp } from './cli-filing.ts';
import { git } from './cli-git.ts';
import { fileSha, loadManifest } from './cli-manifest.ts';
import type { Command, Context } from './command.ts';
import * as clock from './inbox/clock.ts';
import * as facts from './inbox/facts.ts';
import { type FilingProbe, type Plan, Refused, planFiling } from './inbox/filer.ts';
import { DEFAULT_MAX_INBOX, type WorkOrder, summaryLines, workOrder } from './inbox/tick.ts';
import { getLogger } from './log.ts';
import { OutsideVault, appendVault, isUnlinked, readExact, readText, readVault, writeAtomic } from './vault-fs.ts';

const log = getLogger('librarian.inbox');

const WORK_ORDER = `${DERIVED}ambient/work-order.json`;
const MEDIA_HASHES = `${DERIVED}ambient/media-hashes.json`;
/** Folders no dossier looks into: tooling, not vault. */
const WALK_SKIP = new Set(['node_modules', '__pycache__']);

// ---- what the disk and git say --------------------------------------------------------------

const isFile = (file: string) => existsSync(file) && statSync(file).isFile();

/** Every file under `dir` of the vault, sorted, dot files and derived output aside. */
function filesUnder(root: string, dir = ''): string[] {
  if (!existsSync(path.join(root, dir))) return [];
  return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.name.startsWith('.') || WALK_SKIP.has(entry.name) || `${rel}/` === DERIVED) return [];
    if (entry.isDirectory()) return filesUnder(root, rel);
    return isFile(path.join(root, rel)) ? [rel] : [];
  });
}

/** Committer time of the newest commit touching each inbox path: the first time a path is seen, newest first. */
function lastCommitTimes(root: string): Map<string, number> {
  const times = new Map<string, number>();
  let current = 0;
  for (const token of git(root, 'log', '-z', '--format=@@%ct', '--name-only', '--no-renames', '--', clock.INBOX).split('\0')) {
    const name = token.replace(/^\n/, '');
    if (/^@@\d+$/.test(name)) current = Number(name.slice(2));
    else if (name && !times.has(name)) times.set(name, current);
  }
  return times;
}

/** The paths under `under` with uncommitted or untracked bytes. */
const dirtyPaths = (root: string, ...under: string[]) => new Set(git(root, 'status', '--porcelain', '-z', '--untracked-files=all', '--no-renames', '--', ...under)
  .split('\0').filter((entry) => entry.length > 3).map((entry) => entry.slice(3)));

function decisions(root: string) {
  const file = path.join(root, clock.DECISIONS_PATH);
  return clock.standingDecisions(existsSync(file) ? readText(file) : '');
}

/** A file's sha256, read a piece at a time: a recording can run to gigabytes. */
function bigSha(file: string): string {
  const hash = createHash('sha256');
  const piece = Buffer.alloc(1 << 20);
  const fd = openSync(file, 'r');
  try {
    for (let n = readSync(fd, piece); n; n = readSync(fd, piece)) hash.update(piece.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

type MediaCache = Record<string, { size: number; mtime: number; sha256: string }>;

/** The media's sha256, kept by size and mtime so that a tick does not hash a recording again. Losing the cache costs one hash. */
function mediaSha(root: string, media: string): string {
  const file = path.join(root, MEDIA_HASHES);
  let cache: MediaCache = {};
  if (existsSync(file)) {
    try {
      cache = JSON.parse(readText(file)) as MediaCache;
    } catch (err) {
      log.warning(`media hash cache ${file} unreadable (${(err as Error).message}); rebuilding`);
    }
  }
  const { size, mtimeMs: mtime } = statSync(media);
  const held = cache[media];
  if (held?.size === size && held.mtime === mtime) return held.sha256;
  const sha256 = bigSha(media);
  try {
    writeAtomic(root, MEDIA_HASHES, `${JSON.stringify({ ...cache, [media]: { size, mtime, sha256 } }, null, 1)}\n`);
  } catch (err) {
    log.warning(`media hash cache ${file} not written (${(err as Error).message})`);
  }
  return sha256;
}

/** A note's text for its properties; '' for a file that is not read as a note. */
function noteText(root: string, rel: string): string {
  if (!facts.isNotePath(rel)) return '';
  try {
    return readExact(path.join(root, rel));
  } catch (err) {
    log.warning(`${rel}: not read: ${(err as Error).message}`);
    return '';
  }
}

function statusRows(root: string, quietHours: number, now: Date): clock.Row[] {
  const media: facts.MediaProbe = { isFile, size: (f) => statSync(f).size, sha: (f) => mediaSha(root, f) };
  return clock.statusRows(filesUnder(root, 'inbox').sort(), {
    now, quietHours, committed: lastCommitTimes(root), dirty: dirtyPaths(root, clock.INBOX), decisions: decisions(root),
  }, {
    text: (rel) => noteText(root, rel),
    sha: (rel) => fileSha(path.join(root, rel)),
    hold: (rel, state) => facts.hold(rel, state, () => readExact(path.join(root, rel)), (fields) => facts.mediaProblem(fields, media)),
  });
}

function viewInput({ root, layout, scheme }: Context): facts.ViewInput {
  const { notes, attachments } = readVault(root, layout);
  return { notes, attachments, files: filesUnder(root), records: loadManifest(root, layout), scheme, layout, raw: (rel) => readExact(path.join(root, rel)) };
}

/** Fact sheets over one reading of the vault, made when the first is asked for. */
function dossiers(context: Context): (rel: string) => Record<string, unknown> {
  let view: facts.View | null = null;
  const { root } = context;
  return (rel) => {
    const bytes = readFileSync(path.join(root, rel));
    view ??= facts.buildView(viewInput(context));
    const authors = git(root, 'log', '--format=%an', '--', rel).split('\n').filter(Boolean);
    return facts.dossier(view, rel, {
      bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), authors: [...new Set(authors)],
      // a sheet is still owed for a note with a bad byte
      text: facts.isNotePath(rel) ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes) : null,
    });
  };
}

// ---- the commands ---------------------------------------------------------------------------

/** A number option, its default, or null after saying why it is none. */
function numberOf({ args, io }: Context, name: string, fallback: number): number | null {
  const given = args.values.get(name);
  if (given === undefined) return fallback;
  const value = Number(given);
  if (given.trim() && !Number.isNaN(value)) return value;
  io.stderr(`librarian: error: argument ${name}: invalid number: '${given}'\n`);
  return null;
}

function status(context: Context): number {
  const { args, root, print } = context;
  const quiet = numberOf(context, '--quiet-hours', clock.DEFAULT_QUIET_HOURS);
  if (quiet === null) return 2;
  const rows = statusRows(root, quiet, new Date());
  if (args.flags.has('--json')) print(JSON.stringify(rows, null, 2));
  else for (const row of rows) print(`${row.state.padEnd(13)} ${row.path}  (${row.why})`);
  return 0;
}

function factsOf(context: Context): number {
  const paths = context.args.repeated.get('--path');
  if (!paths) {
    context.io.stderr('librarian: error: the following arguments are required: --path\n');
    return 2;
  }
  const sheet = dossiers(context);
  context.print(JSON.stringify(Object.fromEntries(paths.map(clock.asPosix).map((rel) => [rel, sheet(rel)])), null, 2));
  return 0;
}

function decide({ args, root, print }: Context): number {
  const value = (name: string) => args.values.get(name)!;
  const given = path.join(root, clock.asPosix(value('--path')));
  const line = clock.decisionLine(clock.decisionRecord({
    path: value('--path'), decision: value('--decision'), reason: value('--reason'), by: args.values.get('--by') ?? 'librarian',
    now: new Date(), isFile: isFile(given), sha256: () => fileSha(given),
  }));
  const file = path.join(root, clock.DECISIONS_PATH);
  const before = existsSync(file) ? readText(file) : '';
  appendVault(root, clock.DECISIONS_PATH, `${before && !before.endsWith('\n') ? '\n' : ''}${line}`);
  print(line.trimEnd());
  return 0;
}

function filingProbe(context: Context): FilingProbe {
  const { root } = context;
  const at = (rel: string) => path.join(root, rel);
  return {
    isFile: (rel) => isFile(at(rel)),
    exists: (rel) => existsSync(at(rel)),
    read: (rel) => readExact(at(rel)),
    sha: (rel) => fileSha(at(rel)),
    uncommitted: (rel) => dirtyPaths(root, rel).size > 0,
    created: (rel) => {
      const added = git(root, 'log', '--follow', '--diff-filter=A', '--format=%ct', '--', rel).trim().split('\n').at(-1);
      return added ? new Date(Number(added) * 1000).toISOString().slice(0, 10) : null;
    },
    vault: () => viewInput(context),
  };
}

/** Refuses a file that a filing would move or stage through a link: it would leave the library, or git would not follow. */
function refuseLinks(root: string, ...files: string[]): void {
  for (const rel of files) {
    let unlinked: boolean;
    try {
      unlinked = isUnlinked(root, rel);
    } catch (err) {
      if (!(err instanceof OutsideVault)) throw err;
      throw new Refused(err.message, { cause: err });
    }
    if (!unlinked) throw new Refused(`${rel} goes through a link, which git does not follow; name the file or folder it leads to`);
  }
}

/** The plan, checked as far as it can be before anything is written; throws Refused. */
function checkedPlan(context: Context): Plan {
  const { args, root } = context;
  let fields: unknown;
  try {
    fields = JSON.parse(args.values.get('--fields')!);
  } catch (err) {
    throw new Refused(`--fields is not JSON: ${(err as Error).message}`, { cause: err });
  }
  const [from, to] = [args.values.get('--path')!, args.values.get('--dest')!];
  refuseLinks(root, clock.asPosix(from), clock.asPosix(to));
  const plan = planFiling(filingProbe(context), { path: from, dest: to, fields, now: new Date() });
  refuseLinks(root, context.layout.manifestPath, ...(args.flags.has('--fix-links') ? plan.readdressed.keys() : []));
  if (args.flags.has('--dry-run')) return plan;
  if (plan.lint_fails) throw new Refused(`lint would fail on the filed page: ${plan.lint.join('; ')}`);
  if (args.flags.has('--fix-links') && plan.readdressed.size) {
    const [dirty] = dirtyPaths(root, ...plan.readdressed.keys());
    if (dirty !== undefined) throw new Refused(`--fix-links: ${dirty} has uncommitted changes; commit it first`);
  }
  return plan;
}

/** The plan's JSON, without the pages' text. */
const summary = ({ text: _, readdressed: __, ...said }: Plan) => JSON.stringify(said, null, 2);

/** Finishes the filing that was cut short, where this run asks for that one. */
function resume(context: Context, filing: Filing): number {
  const { args, print } = context;
  const asked = (name: string) => clock.asPosix(args.values.get(name)!);
  if (args.flags.has('--dry-run') || asked('--path') !== filing.path || asked('--dest') !== filing.dest) {
    throw new Refused(`an earlier filing was cut short and has to be finished first: run \`${commandFor(filing)}\``);
  }
  if (args.values.get('--fields') !== filing.fields) log.warning('finishing the filing as it was planned; the --fields of this run are not used');
  print(JSON.stringify(carryOut(context, filing), null, 2));
  return 0;
}

function fileNote(context: Context): number {
  const { args, root, io, print } = context;
  const pending = cutShort(root);
  if (pending) return resume(context, pending);
  const plan = checkedPlan(context);
  if (args.flags.has('--dry-run')) {
    io.stdout(plan.text);
    io.stderr(`${summary(plan)}\n`);
    return plan.lint_fails ? 1 : 0;
  }
  const filing = drawUp(context, plan, args.flags.has('--fix-links'), args.values.get('--fields')!);
  print(JSON.stringify(carryOut(context, filing), null, 2));
  return 0;
}

function file(context: Context): number {
  try {
    return fileNote(context);
  } catch (err) {
    if (!(err instanceof Refused)) throw err;
    context.io.stderr(`refused: ${err.message}\n`);
    return 2;
  }
}

/** The last order written, for its fact sheets, or null. */
function lastOrder(file: string): WorkOrder | null {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readText(file)) as WorkOrder;
  } catch (err) {
    log.warning(`previous work order ${file} unreadable (${(err as Error).message}); computing facts again`);
    return null;
  }
}

function tick(context: Context): number {
  const { args, root, io, print } = context;
  const quietHours = numberOf(context, '--quiet-hours', clock.DEFAULT_QUIET_HOURS);
  const maxInbox = numberOf(context, '--max-inbox', DEFAULT_MAX_INBOX);
  if (quietHours === null || maxInbox === null) return 2;
  if (io.env['HOARD_AMBIENT_DISPATCH']) log.warning('HOARD_AMBIENT_DISPATCH is set, and nothing is dispatched here');
  const now = new Date();
  const file = path.join(root, WORK_ORDER);
  const order = workOrder({
    rows: statusRows(root, quietHours, now), head: git(root, 'rev-parse', 'HEAD').trim(), now, quietHours, maxInbox,
    previous: lastOrder(file), sha: (rel) => fileSha(path.join(root, rel)), facts: dossiers(context),
  });
  const written = `${JSON.stringify(order, null, 2)}\n`;
  writeAtomic(root, WORK_ORDER, written);
  if (args.flags.has('--json')) io.stdout(written);
  else summaryLines(order, file).forEach(print);
  return order.has_work ? 1 : 0;
}

const NO_DISPATCH = 'nothing is dispatched here; hoard\'s librarian runs a command from its tick';

export const inboxCommands: Record<string, Command> = {
  'inbox status': { spec: { values: ['--quiet-hours'], flags: ['--json'] }, run: status },
  'inbox facts': { spec: { repeated: ['--path'] }, run: factsOf },
  'inbox decide': {
    spec: {
      values: ['--path', '--decision', '--reason', '--by'], required: ['--path', '--decision', '--reason'],
      choices: { '--decision': ['keep', 'defer', 'clear'] },
    },
    run: decide,
  },
  'inbox file': {
    spec: { values: ['--path', '--dest', '--fields'], required: ['--path', '--dest', '--fields'], flags: ['--dry-run', '--fix-links'] },
    run: file,
  },
  'ambient tick': {
    spec: {
      values: ['--quiet-hours', '--max-inbox'], flags: ['--json'],
      refused: { '--dispatch': NO_DISPATCH, '--redispatch-hours': NO_DISPATCH, '--timeout': NO_DISPATCH },
    },
    run: tick,
  },
};
