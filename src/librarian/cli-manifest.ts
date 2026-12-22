// The commands that write the provenance manifest: `record`, `retire`, `move` and
// `repair`, over the pure functions of manifest.ts, with hoard's arguments, exit codes
// and lines. The manifest is append-only; only `repair --apply` rewrites it.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { Command, Context } from './command.ts';
import { getLogger } from './log.ts';
import * as mf from './manifest.ts';
import type { Layout } from './scheme.ts';
import { appendVault, readText, writeAtomic } from './vault-fs.ts';

const log = getLogger('librarian.cli');

const METHODS = ['verbatim', 'converted', 'snapshot', 'split'] as const;

export const fileSha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
/** The moment of a record, as Python's isoformat() writes it. */
export const recordTime = (at: Date) => at.toISOString().replace('Z', '+00:00');

export function loadManifest(root: string, layout: Layout): mf.ManifestRecordV1[] {
  const file = path.join(root, layout.manifestPath);
  return existsSync(file) ? mf.parseManifest(readText(file)) : [];
}

/** Appends records, each on a line of its own, in one write: all of them or none. */
function appendLines(root: string, layout: Layout, records: readonly mf.ManifestRecordV1[]): void {
  if (!records.length) return;
  const file = path.join(root, layout.manifestPath);
  const before = existsSync(file) ? readText(file) : '';
  appendVault(root, layout.manifestPath, `${before && !before.endsWith('\n') ? '\n' : ''}${records.map(mf.serialiseRecord).join('')}`);
}

/** Appends a record unless it is there already; returns whether it wrote. */
export function addRecord(root: string, layout: Layout, record: mf.ManifestRecordV1): boolean {
  if (!mf.appendRecord(loadManifest(root, layout), record).added) return false;
  appendLines(root, layout, [record]);
  return true;
}

function record({ args, io, root, layout, print }: Context): number {
  const [src, dest, method] = ['--src', '--dest', '--method'].map((n) => args.values.get(n)!) as [string, string, mf.ManifestRecordV1['method']];
  const given = args.values.get('--src-file') ?? (existsSync(path.resolve(io.cwd, src)) ? src : undefined);
  const line: mf.ManifestRecordV1 = {
    src, dest, method,
    src_sha256: given === undefined ? null : fileSha(path.resolve(io.cwd, given)),
    ingested_at: recordTime(new Date()),
  };
  if (method === 'verbatim') {
    const file = path.join(root, dest);
    if (dest.endsWith('.md')) line.body_sha256 = createHash('sha256').update(mf.hashedBody(readText(file))).digest('hex');
    else line.file_sha256 = fileSha(file);
  }
  const reviewed = args.values.get('--reviewed');
  if (reviewed) line.reviewed = reviewed;
  addRecord(root, layout, line);
  print('recorded or already present');
  return 0;
}

function retire({ args, root, layout, print }: Context): number {
  const dest = args.values.get('--dest')!;
  if (existsSync(path.join(root, dest))) {
    log.error(`retire: ${dest} still exists -- remove or rename it first`);
    return 3;
  }
  const added = addRecord(root, layout, {
    dest, method: 'retire', successor: args.values.get('--successor') ?? null,
    reason: args.values.get('--reason')!, retired_at: recordTime(new Date()),
  });
  print(added ? 'retired' : 'duplicate -- skipped');
  return 0;
}

function move({ args, root, layout, print }: Context): number {
  const [from, to] = [args.values.get('--from')!, args.values.get('--to')!];
  if (existsSync(path.join(root, from))) {
    log.error(`move: ${from} still exists -- git mv it first`);
    return 3;
  }
  if (!existsSync(path.join(root, to))) {
    log.error(`move: ${to} not found -- the file must already sit there`);
    return 3;
  }
  const held = loadManifest(root, layout);
  const records = mf.moveRecords(held, from, to, {
    successor: args.values.get('--successor') ?? null, reason: args.values.get('--reason')!, now: recordTime(new Date()),
  });
  const rewrites = mf.successorRewrites([...held, ...records], from, to);
  appendLines(root, layout, [...records, ...rewrites]);
  print(`moved ${from} -> ${to} (${records.length} record(s), ${rewrites.length} successor(s) repointed)`);
  return 0;
}

function repair({ args, root, layout, print }: Context): number {
  const vaultRoot = existsSync(root) ? realpathSync(root) : root;
  const records = loadManifest(root, layout);
  const { records: repaired, changes } = mf.repairRecords(records, vaultRoot);
  for (const [old, fixed] of changes) print(`dest absolute -> vault-relative: ${old} -> ${fixed}`);
  const stranded = mf.unrepairableDests(records, vaultRoot);
  for (const dest of stranded) print(`dest absolute, NOT under ${vaultRoot} -- run repair on that checkout: ${dest}`);
  if (!changes.length) {
    if (stranded.length) {
      log.info(`repair: ${stranded.length} record(s) need another checkout`);
      return 1;
    }
    log.info(`repair: nothing to fix across ${records.length} record(s)`);
    return 0;
  }
  if (!args.flags.has('--apply')) {
    log.info(`repair: ${changes.length} record(s) need fixing; re-run with --apply`);
    return 1;
  }
  writeAtomic(root, layout.manifestPath, repaired.map(mf.serialiseRecord).join(''));
  log.info(`repair: fixed ${changes.length} record(s) across ${records.length}`);
  return 0;
}

export const manifestCommands: Record<string, Command> = {
  record: {
    spec: {
      values: ['--src', '--src-file', '--dest', '--method', '--reviewed'], required: ['--src', '--dest', '--method'],
      choices: { '--method': METHODS },
    },
    run: record,
  },
  retire: { spec: { values: ['--dest', '--successor', '--reason'], required: ['--dest', '--reason'] }, run: retire },
  move: { spec: { values: ['--from', '--to', '--successor', '--reason'], required: ['--from', '--to', '--reason'] }, run: move },
  repair: { spec: { flags: ['--apply'] }, run: repair },
};
