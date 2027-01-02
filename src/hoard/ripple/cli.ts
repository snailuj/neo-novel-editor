// npm run ripple -- COMMAND --vault <library> [--librarian <email>] [--limit N] [--json]
//
// Ripple without the app, for a job on a clock: it finds what needs a judge and takes in
// the judge's answers. It applies nothing and commits nothing. Each proposal waits in the
// app for the writer, as one from Run Ripple does.
//
//   scan    lists the notes that name a page they do not link, and have not been rippled
//           since that page was made (unlinked.ts). With --ask, each gets a packet for the
//           judge, at most --limit of them; the rest are found again next time.
//   run     what Run Ripple does: a packet for each page changed since the last run, and
//           each answer read. Needs --librarian, the librarian's address in git, to tell
//           the writer's changes from the librarian's.
//   status  lists the packets that wait for a judge, with where each answer goes.
//
// Notes rippled before this log began, and notes the writer set aside, are named in
// .neo/ripple/seen.jsonl: {"page": ID, "at": TIME} or {"page": ID, "skip": true}.
//
// Exit: 0 done, 1 an answer could not be taken, 2 usage, 3 error.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { changedSince, showAt } from '../../../server/history/history.ts';
import { toRepo } from '../../../server/history/pathspec.ts';
import { createGit } from '../../../server/history/runner.ts';
import { git as gitNow } from '../../librarian/cli-git.ts';
import { bornTimes } from '../../librarian/cli-history.ts';
import { isHtmlNote, linkedText, noteBlocks } from '../../librarian/html-note.ts';
import { linksIn } from '../../librarian/links.ts';
import { linkedTexts } from '../html.ts';
import { MarkStore } from '../marks/store.ts';
import { PageStore } from '../pages/store.ts';
import { ownerOf } from '../review/owner.ts';
import { Ripple, type Overview } from './engine.ts';
import { pageProperties } from './library.ts';
import { Rulings, type RippleState } from './rulings.ts';
import { describeRun } from './summary.ts';
import { unlinkedNames, type Flagged, type ScanPage, type Seen } from './unlinked.ts';

class UsageError extends Error {}

const USAGE = 'usage: ripple {scan [--ask] [--limit N], run --librarian EMAIL, status} --vault DIR [--json]';

const log = (level: string, message: string, data?: unknown): void => {
  if (level !== 'debug') process.stderr.write(`${JSON.stringify({ level, message, data })}\n`);
};

/** Every string a property holds, however deep. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return typeof value === 'object' && value !== null ? Object.values(value).flatMap(strings) : [];
}

const HEADING = /^h[1-6]$/;

function blocksOf(html: string): ScanPage['blocks'] {
  if (!isHtmlNote(html)) return linkedTexts(html).map((text) => ({ text, heading: false }));
  return noteBlocks(html).filter((b) => b.kind !== 'code').map((b) => ({ text: linkedText(b.inner), heading: HEADING.test(b.kind) }));
}

async function scanPages(library: string, store: PageStore): Promise<ScanPage[]> {
  const born = bornTimes(library, ['wiki', 'lore']);
  const pages: ScanPage[] = [];
  for (const entry of await store.list()) {
    const file = await store.read(entry.id);
    if (!file) continue; // gone since the listing
    const properties = pageProperties(library, entry.id, file.html, log);
    const blocks = blocksOf(file.html);
    pages.push({
      id: entry.id, title: entry.title, blocks, born: born.get(entry.id) ?? null,
      aliases: strings(properties['aliases']).filter((a) => a.trim()),
      links: [...blocks.map((b) => b.text), ...strings(properties)].flatMap(linksIn),
    });
  }
  return pages;
}

interface SeenLine { page: string; at?: string; skip?: boolean }

/** What was rippled and when: this log's judged jobs, and the notes seen.jsonl names. */
export function seenIn(library: string, state: RippleState): Seen {
  const rippled = new Map<string, number>();
  const skipped = new Set<string>();
  const saw = (page: string, at: string) => {
    const time = Date.parse(at) / 1000;
    if (Number.isNaN(time)) throw new Error(`.neo/ripple/seen.jsonl: ${JSON.stringify(at)} is not a time`);
    rippled.set(page, Math.max(time, rippled.get(page) ?? 0));
  };
  const file = path.join(library, '.neo', 'ripple', 'seen.jsonl');
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()) : [];
  for (const line of lines) {
    const { page, at, skip } = JSON.parse(line) as SeenLine;
    if (skip) skipped.add(page);
    if (at) saw(page, at);
  }
  for (const job of state.jobs.values()) if (job.state === 'judged') saw(job.source.page, job.at);
  const renames = path.join(library, '.neo', 'pages', 'renames.json');
  for (const { from, to } of existsSync(renames) ? JSON.parse(readFileSync(renames, 'utf8')) as { from: string; to: string }[] : []) {
    if (skipped.has(from)) skipped.add(to);
    if (rippled.has(from) && !rippled.has(to)) rippled.set(to, rippled.get(from)!);
  }
  return { rippled, skipped };
}

function open(library: string, librarian: string) {
  const store = new PageStore({ library: () => library, log });
  const git = createGit({ hooksPath: path.join(library, '.git', 'no-hooks'), log });
  const head = async () => gitNow(library, 'rev-parse', 'HEAD').trim();
  const inTheApp = () => { throw new Error('ripple changes a page only in the app'); };
  const ripple = new Ripple({
    library: () => library, pages: store, log, ownerOf: (root, page) => ownerOf(root, page, log),
    marks: new MarkStore({ library: () => library, head, log }),
    layer: {
      head, show: (commit, rel) => showAt(git, toRepo(library), commit, rel),
      changed: (from, to, under) => changedSince(git, toRepo(library), librarian, { from, to, under, log }),
      around: inTheApp, release: inTheApp, held: () => [],
    },
  });
  return { store, ripple };
}

export interface Scan {
  flagged: Flagged[];
  /** The packets --ask wrote, or found waiting. */
  packets: string[];
}

export async function scan(library: string, ask: number): Promise<Scan> {
  const { store, ripple } = open(library, '');
  const state = new Rulings(() => library).read();
  const flagged = unlinkedNames(await scanPages(library, store), seenIn(library, state));
  const packets: string[] = [];
  for (const { page, names } of flagged.slice(0, ask)) {
    const { packet } = await ripple.ask({ page }, names);
    if (packet) packets.push(packet);
  }
  return { flagged, packets };
}

const waiting = ({ jobs }: Overview) => jobs.map((j) => `${j.title}\n  packet ${j.packet}\n  answer ${j.answer}${j.problem ? `\n  problem ${j.problem}` : ''}`);

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true,
    options: { vault: { type: 'string' }, librarian: { type: 'string' }, limit: { type: 'string' }, ask: { type: 'boolean' }, json: { type: 'boolean' } },
  });
  const [command, ...extra] = positionals;
  if (!command || extra.length || !values.vault) throw new UsageError(USAGE);
  const library = realpathSync(values.vault);
  const print = (data: unknown, lines: string[]) => process.stdout.write(`${values.json ? JSON.stringify(data, null, 2) : lines.join('\n')}\n`);
  // a shallow clone holds no page's first commit, so every page would look new
  if (gitNow(library, 'rev-parse', '--is-shallow-repository').trim() === 'true') throw new Error(`${library} is a shallow clone: fetch its whole history first`);
  if (command === 'scan') {
    const limit = values.limit === undefined ? Infinity : Number(values.limit);
    if (!(limit > 0)) throw new UsageError('--limit takes a number above 0');
    const found = await scan(library, values.ask ? limit : 0);
    print(found, [
      ...found.flagged.map((f) => `${f.page}: ${f.names.join(', ')}`),
      `${found.flagged.length} to ripple again${values.ask ? `, ${found.packets.length} with a packet` : ''}`,
    ]);
    return 0;
  }
  if (command === 'run') {
    if (!values.librarian) throw new UsageError('run needs --librarian, the librarian\'s address in git');
    const { ripple } = open(library, values.librarian);
    const summary = await ripple.run();
    const { message, detail } = describeRun(summary);
    print(summary, [message, detail]);
    return summary.problems.length ? 1 : 0;
  }
  if (command === 'status') {
    const view = open(library, '').ripple.overview();
    print(view, [...waiting(view), `${view.jobs.length} waiting for the judge, ${view.proposals.length} for the writer`]);
    return 0;
  }
  throw new UsageError(USAGE);
}

if (process.argv[1] && import.meta.filename === realpathSync(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err: unknown) => {
    const usage = err instanceof UsageError || (err as { code?: string }).code?.startsWith('ERR_PARSE_ARGS');
    process.stderr.write(`ripple: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = usage ? 2 : 3;
  });
}
