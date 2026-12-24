// `librarian relink`: the rewrites pending over a library, and with `--apply` the writing
// of those in HTML notes. A Markdown note's are reported and left to hoard's librarian.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { type Command, type Context, UsageError } from './command.ts';
import { getLogger } from './log.ts';
import { applyRewrites, pageFinder, rewriteHtml } from './relink-html.ts';
import * as relink from './relink.ts';
import { inVault, readExact, readText, readVault, writeAtomic } from './vault-fs.ts';

const log = getLogger('librarian.relink');

function timed<T>({ io }: Context, work: () => T): T {
  if (io.env['HOARD_TIMING'] !== '1') return work();
  const start = performance.now();
  try {
    return work();
  } finally {
    io.stderr(`relink: ${Math.round(performance.now() - start)}ms\n`);
  }
}

/** What the command line asks for, apart from whether to write it. */
function asked({ args, io }: Context) {
  const mapFile = args.values.get('--map-file');
  return {
    mapping: relink.parseMap(args.repeated.get('--map') ?? null, args.repeated.get('--map-pipe') ?? null,
      mapFile === undefined ? null : readText(path.resolve(io.cwd, mapFile)), mapFile),
    scope: (args.values.get('--scope') ?? 'all') as relink.Scope,
    mapOnly: args.flags.has('--map-only'),
  };
}

/** One reading of the library: what is pending, and the rewriter of one HTML note as that reading found the pages. */
function pass({ root, layout }: Context, { mapping, scope, mapOnly }: ReturnType<typeof asked>) {
  const { notes, attachments } = readVault(root, layout);
  const find = pageFinder(notes, attachments, layout);
  const read = (rel: string) => readExact(path.join(root, rel));
  const rewrite = (rel: string, html: string) => rewriteHtml(rel, html, {
    mapping, mapOnly, find, layout, owners: relink.SCOPES[scope], exists: (to) => existsSync(path.join(root, to)),
  });
  const report = relink.plan(notes, mapping, scope, mapOnly, { attachments, layout, html: (rel) => rewrite(rel, read(rel)) });
  return { report, read, rewrite };
}

const isHtml = (r: relink.Rewrite) => r.relpath.endsWith('.html');

/** Writes the HTML notes' rewrites; 3 for one left undone, 1 for any a Markdown note waits on, else 0. */
function apply(context: Context, wanted: ReturnType<typeof asked>): number {
  const { root, print } = context;
  const { report, read, rewrite } = pass(context, wanted);
  const markdown = report.rewrites.filter((r) => !isHtml(r));
  // before the first write, so that a refusal leaves every note as it was
  report.rewrites.filter(isHtml).forEach((r) => inVault(root, r.relpath));
  const { applied, findings } = applyRewrites(report.rewrites.filter(isHtml), {
    read, rewrite, write: (rel, text) => writeAtomic(root, rel, text),
  });
  relink.reportLines(applied, [...report.notes, ...findings], 'applied').forEach(print);
  relink.reportLines(markdown, [], 'pending').forEach(print);
  if (!report.rewrites.length) print('librarian relink: nothing to rewrite');
  // a second reading proves the first one finished the job
  const left = applied.length || findings.length ? pass(context, wanted).report.rewrites.filter(isHtml).length : 0;
  if (left || findings.length) {
    log.error(`relink: ${left} rewrite(s) still pending after apply`);
    return 3;
  }
  return markdown.length ? 1 : 0;
}

function check(context: Context, wanted: ReturnType<typeof asked>): number {
  const { args, print } = context;
  const { report } = pass(context, wanted);
  relink.reportLines(report.rewrites, report.notes, 'pending').forEach(print);
  const verb = args.flags.has('--check') ? 'librarian relink --check' : 'librarian relink';
  if (!report.rewrites.length) print(`${verb}: nothing to rewrite`);
  return report.rewrites.length ? 1 : 0;
}

function run(context: Context): number {
  const { flags } = context.args;
  if (flags.has('--apply') && flags.has('--check')) throw new Error('--apply and --check are exclusive');
  let wanted: ReturnType<typeof asked>;
  try {
    wanted = asked(context);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    context.io.stderr(`librarian relink: error: ${err.message}\n`);
    return 2;
  }
  return timed(context, () => (flags.has('--apply') ? apply : check)(context, wanted));
}

export const relinkCommands: Record<string, Command> = {
  relink: {
    spec: {
      values: ['--scope', '--map-file'],
      repeated: ['--map', '--map-pipe'],
      flags: ['--apply', '--check', '--map-only'],
      choices: { '--scope': Object.keys(relink.SCOPES) },
    },
    run,
  },
};
