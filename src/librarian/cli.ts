// The librarian's command line: deterministic checks over a vault on disk. Ported from
// hoard's cli.py, for the commands this port carries: lint, dangling, quotes, verify,
// duplicates, check, and those of COMMANDS.
//
//   npm run librarian -- <command> [--vault DIR] [--scheme FILE] [--layout hoard] ...
//
// Findings go to stdout one per line, as hoard prints them; log records go to stderr as
// JSON lines. Exit: 0 clean, 1 findings, 2 usage, 3 error (and check's 2 for a changed
// source). HOARD_TIMING=1 times each command on stderr.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { runGit, runGitBytes } from './cli-git.ts';
import { inboxCommands } from './cli-inbox.ts';
import { loadManifest, manifestCommands } from './cli-manifest.ts';
import { blameOwnership } from './cli-owners.ts';
import { propertyCommands } from './cli-props.ts';
import { relinkCommands } from './cli-relink.ts';
import { sweepCommands } from './cli-sweep.ts';
import { tableCommands } from './cli-tables.ts';
import { taskCommands } from './cli-tasks.ts';
import { type Args, type Command, type Context, type Io, type Spec, UsageError, parseArgs } from './command.ts';
import * as dangling from './dangling.ts';
import * as lint from './lint.ts';
import { type LogRecord, getLogger, setLogSink } from './log.ts';
import * as mf from './manifest.ts';
import * as quotes from './quotes.ts';
import { DEFAULT_SCHEME, HOARD_LAYOUT, type Scheme, schemeFrom } from './scheme.ts';
import { readLog, readText, readVault } from './vault-fs.ts';

export type { Io } from './command.ts';

const log = getLogger('librarian.cli');

const processIo: Io = {
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
  env: process.env,
  cwd: process.cwd(),
};


const SPECS: Record<string, Spec> = {
  lint: { values: ['--librarian'] },
  dangling: { values: ['--match'] },
  quotes: { values: ['--librarian'] },
  verify: {},
  duplicates: {},
  check: { values: ['--src', '--src-file'], required: ['--src'] },
};

/** The commands that have a file of their own, by name; one with two words is two arguments. */
const COMMANDS: Record<string, Command> = {
  ...propertyCommands, ...tableCommands, ...manifestCommands, ...inboxCommands, ...relinkCommands,
  ...taskCommands, ...sweepCommands,
};

const USAGE = `usage: librarian {${[...Object.keys(SPECS), ...Object.keys(COMMANDS)].join(',')}} [--vault DIR] [--scheme FILE]`;

/** The command the arguments name, and what is left of them. */
function commandOf(argv: readonly string[]): [cmd: string, spec: Spec, rest: string[]] {
  const [first, ...rest] = argv;
  if (!first) throw new UsageError('the following arguments are required: command');
  const pair = `${first} ${rest[0] ?? ''}`;
  if (Object.hasOwn(COMMANDS, pair)) return [pair, COMMANDS[pair]!.spec, rest.slice(1)];
  const spec = Object.hasOwn(COMMANDS, first) ? COMMANDS[first]!.spec : Object.hasOwn(SPECS, first) ? SPECS[first] : undefined;
  if (!spec) throw new UsageError(`invalid choice: '${first}'`);
  return [first, spec, rest];
}

/** A scheme file: JSON naming any of DEFAULT_SCHEME's keys, each the same shape. */
function loadScheme(file: string): Scheme {
  return schemeFrom(JSON.parse(readText(file)), file);
}

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

const HEX40 = /^[0-9a-f]{40}$/;

/**
 * Whether any version of dest in git history hashes to want: the body for Markdown, the
 * bytes otherwise. Each revision is paired with the path the file had then, so a rename
 * is followed. A folder that is no repository has no history.
 */
function hashInHistory(root: string, dest: string, want: string, md: boolean): boolean {
  const out = runGit(root, ['log', '--follow', '--format=%H', '--name-only', '--', dest]);
  const pairs: [string, string][] = [];
  let rev: string | null = null;
  for (const raw of (out.stdout ?? '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (HEX40.test(line)) rev = line;
    else if (rev) pairs.push([rev, line]);
  }
  for (const [at, file] of pairs) {
    // Bytes, not text: a binary dest read as text would be a false accusation.
    const blob = runGitBytes(root, ['show', `${at}:${file}`]);
    if (blob.status !== 0) continue;
    // Python decodes the blob without universal newlines, so neither does this.
    const got = md ? sha256(mf.hashedBody(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(blob.stdout)))
      : sha256(blob.stdout);
    if (got === want) return true;
  }
  return false;
}

function probe(root: string): mf.VerifyProbe {
  const at = (rel: string) => path.resolve(root, rel);
  return {
    exists: (rel) => existsSync(at(rel)),
    bodySha: (rel) => sha256(mf.hashedBody(readText(at(rel)))),
    fileSha: (rel) => sha256(readFileSync(at(rel))),
    hashInHistory: (dest, want, md) => hashInHistory(root, dest, want, md),
  };
}

function contextOf(args: Args, io: Io): Context {
  const schemeFile = args.values.get('--scheme');
  return {
    args, io, layout: HOARD_LAYOUT,
    root: path.resolve(io.cwd, args.values.get('--vault') ?? '.'),
    scheme: schemeFile === undefined ? DEFAULT_SCHEME : loadScheme(path.resolve(io.cwd, schemeFile)),
    print: (line) => io.stdout(`${line}\n`),
  };
}

function run({ args, io, root, layout, scheme, print }: Context): number {
  const timed = <T>(label: string, work: () => T): T => {
    if (io.env['HOARD_TIMING'] !== '1') return work();
    const start = performance.now();
    try {
      return work();
    } finally {
      io.stderr(`${label}: ${Math.round(performance.now() - start)}ms\n`);
    }
  };
  switch (args.cmd) {
    case 'lint': {
      const findings = timed('lint', () => {
        const { notes, attachments } = readVault(root, layout);
        const logText = readLog(root, layout);
        const protectedLines = blameOwnership(root, args.values.get('--librarian'));
        return lint.checkVault(notes, { attachments, scheme, layout, logText, protectedLines });
      });
      findings.forEach(print);
      // Informational findings print but never fail the check.
      return lint.fails(findings) ? 1 : 0;
    }
    case 'dangling': {
      let items = timed('dangling', () => {
        const { notes, attachments } = readVault(root, layout);
        return dangling.collect(notes, attachments, layout);
      });
      const match = args.values.get('--match');
      if (match) items = dangling.matching(items, match);
      dangling.report(items).forEach(print);
      // Unresolved links are outlining, not debt: only a near miss fails.
      return items.some((d) => d.near) ? 1 : 0;
    }
    case 'quotes': {
      const protectedLines = blameOwnership(root, args.values.get('--librarian'));
      const findings = timed('quotes', () => quotes.checkVault(readVault(root, layout).notes, { layout, protectedLines }));
      findings.forEach(print);
      return quotes.fails(findings) ? 1 : 0;
    }
    case 'verify': {
      const errors = timed('verify', () => mf.verify(loadManifest(root, layout), probe(root)));
      errors.forEach(print);
      return errors.length ? 1 : 0;
    }
    case 'duplicates': {
      for (const group of mf.duplicates(loadManifest(root, layout))) {
        print(group.map((r) => `${r.src} -> ${r.dest}`).join(' | '));
      }
      return 0;
    }
    case 'check': {
      const src = args.values.get('--src')!;
      const given = args.values.get('--src-file');
      const srcFile = given !== undefined ? path.resolve(io.cwd, given)
        : existsSync(path.resolve(io.cwd, src)) ? path.resolve(io.cwd, src) : null;
      if (srcFile === null) {
        log.error('check: no hashable source (pass --src-file)');
        return 3;
      }
      const srcSha = sha256(readFileSync(srcFile));
      const sameSrc = loadManifest(root, layout).filter((r) => r.src === src);
      const hits = sameSrc.filter((r) => r.src_sha256 === srcSha);
      if (hits.length) {
        print(`ingested (${hits.length} record(s))`);
        return 0;
      }
      if (sameSrc.length) {
        print(`changed (${sameSrc.length} prior record(s))`);
        return 2;
      }
      print('not ingested');
      return 1;
    }
    default:
      throw new Error(`unhandled command ${args.cmd}`);
  }
}

/** Runs one command; returns its exit code. */
export function main(argv: readonly string[], io: Io = processIo): number {
  const previous = setLogSink((record: LogRecord) => {
    if (record.level !== 'debug') io.stderr(`${JSON.stringify(record)}\n`);
  });
  try {
    let args: Args;
    try {
      args = parseArgs(...commandOf(argv));
    } catch (err) {
      if (!(err instanceof UsageError)) throw err;
      io.stderr(`${USAGE}\nlibrarian: error: ${err.message}\n`);
      return 2;
    }
    try {
      const context = contextOf(args, io);
      return COMMANDS[args.cmd]?.run(context) ?? run(context);
    } catch (err) {
      // The boundary: log and escalate through the exit code.
      log.error(`librarian ${args.cmd} failed: ${(err as Error).message}`);
      return 3;
    }
  } finally {
    setLogSink(previous);
  }
}

// Node gives this file's real path, so the path it was run by is followed through any link too.
if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
