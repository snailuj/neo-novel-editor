// An import's plan and its run, with no window: which tree each pick goes to, what would
// come in, then the import tree by tree and what it did, in words. The plugin's main half
// (start.ts) asks with OS message boxes around these; the server answers with them.
import type { ImportTree } from '../pages/identity.ts';
import type { ImportList } from './import-list.ts';
import type { PageImport } from './page-import.ts';
import type { Pick, SortedOf } from './picks.ts';
import { describeSort } from './summary.ts';

// A pick and the tree of page files it goes to.
export type DestPick = Pick & { to: ImportTree };

/** One tree an import fills. */
export interface Target {
  /** In words: sources or the wiki. */
  where: string;
  sort(picks: Pick[]): SortedOf<object>;
  apply(sorted: SortedOf<object>): Promise<Done>;
}

export interface Done {
  imported: number;
  updated: number;
  marks: number;
  marksLeft: number;
  keptAsText: number;
  attachments: number;
  missing: string[];
}

/** The two trees an import fills; `wrote` is told once a tree has taken its pages. */
export class Targets {
  readonly sources: Target;
  readonly wiki: Target;

  constructor(tree: (tree: ImportTree) => PageImport, wrote: () => Promise<unknown>) {
    this.sources = treeTarget(tree('sources'), wrote);
    this.wiki = treeTarget(tree('wiki'), wrote);
  }
}

function treeTarget(into: PageImport, wrote: () => Promise<unknown>): Target {
  return {
    where: into.tree === 'wiki' ? 'the wiki' : 'sources',
    sort: (picks) => into.sort(picks),
    apply: async (sorted) => {
      const a = await into.apply(sorted as ReturnType<PageImport['sort']>);
      await wrote();
      return { imported: a.imported.length, updated: a.updated.length, marks: a.marks, marksLeft: a.marksLeft, keptAsText: a.keptAsText, attachments: a.attachments, missing: a.missing };
    },
  };
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
export const joined = (words: string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);

/** What an import would do: the trees in order (sources, then the wiki), and the words that ask for it. */
export interface Plan {
  groups: { target: Target; sorted: SortedOf<object>; count: number }[];
  /** How many pages would come in or be updated. */
  count: number;
  message: string;
  detail: string;
}

export function planImport(picks: DestPick[], left: ImportList['left'], targets: Targets): Plan {
  const byTree = new Map<ImportTree, { target: Target; picks: Pick[] }>();
  for (const { to, ...pick } of picks) {
    let group = byTree.get(to);
    if (!group) byTree.set(to, group = { target: targets[to], picks: [] });
    group.picks.push(pick);
  }
  const groups = [...byTree.entries()].sort(([a], [b]) => Number(b === 'sources') - Number(a === 'sources')).map(([, g]) => {
    const sorted = g.target.sort(g.picks);
    return { target: g.target, sorted, summary: describeSort(sorted, g.target.where) };
  });
  const count = groups.reduce((n, g) => n + g.summary.count, 0);
  const many = groups.length > 1;
  const leftOut = left.length
    ? `\n\nLeft out by the list: ${left.slice(0, 12).map((l) => `${l.path} (${l.why})`).join(', ')}${left.length > 12 ? ` and ${left.length - 12} more` : ''}.`
    : '';
  const detail = groups.map((g) => (many ? `Into ${g.target.where}:\n\n${g.summary.detail}` : g.summary.detail)).join('\n\n') + leftOut;
  const message = many
    ? (count ? `Import ${count} page${count === 1 ? '' : 's'} into ${joined(groups.filter((g) => g.summary.count).map((g) => g.target.where))}?` : 'Every page picked is already where it goes, or cannot come in.')
    : groups[0]?.summary.message ?? 'The list names no page that can come in.';
  return { groups: groups.map((g) => ({ target: g.target, sorted: g.sorted, count: g.summary.count })), count, message, detail };
}

/** An import that stopped part way: what stopped it, and which trees took their pages first. */
export class ImportStopped extends Error {
  readonly why: string;
  readonly landed: string;

  /** `cause` is what stopped it, for a caller that reports some errors as they are. */
  constructor(why: string, landed: string, cause?: unknown) {
    super(`${why}${landed}`, { cause });
    this.name = 'ImportStopped';
    this.why = why;
    this.landed = landed;
  }
}

/**
 * Runs the plan tree by tree; a tree that stops keeps what was written, the trees after it
 * wait, and ImportStopped says so. Resolves with what came in, in words.
 */
export async function runPlan(plan: Plan, log: (level: 'error' | 'warn' | 'info' | 'debug', message: string, data?: unknown) => void): Promise<{ message: string; detail: string; pages: number }> {
  const done: { target: Target; applied: Done }[] = [];
  for (const g of plan.groups.filter((x) => x.count)) {
    try {
      done.push({ target: g.target, applied: await g.target.apply(g.sorted) });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      log('error', 'wiki.import failed', why);
      const landed = done.length ? ` ${joined(done.map((d) => d.target.where))} took ${plural(done.length, 'its', 'their')} pages before it stopped.` : '';
      throw new ImportStopped(why, landed, err);
    }
  }
  const sum = (f: (a: Done) => number) => done.reduce((n, d) => n + f(d.applied), 0);
  const updated = sum((a) => a.updated);
  const marks = sum((a) => a.marks);
  const marksLeft = sum((a) => a.marksLeft);
  const keptAsText = sum((a) => a.keptAsText);
  const attachments = sum((a) => a.attachments);
  const missing = done.flatMap((d) => d.applied.missing);
  const n = sum((a) => a.imported + a.updated);
  const into = joined(done.map((d) => d.target.where));
  const copiedInto = joined(done.filter((d) => d.applied.attachments).map((d) => d.target.where));
  const said = [
    updated ? `${updated} ${plural(updated, 'page was', 'pages were')} updated from a newer source.` : '',
    marks ? `${marks} ${plural(marks, 'mark', 'marks')} came with them.` : '',
    marksLeft ? `${marksLeft} CriticMarkup ${plural(marksLeft, 'mark was', 'marks were')} left out, because page files cannot hold marks yet.` : '',
    keptAsText ? `${keptAsText} CriticMarkup ${plural(keptAsText, 'mark stays', 'marks stay')} in the text as written, because ${plural(keptAsText, 'it', 'they')} cannot be a mark here.` : '',
    attachments ? `${attachments} ${plural(attachments, 'image or PDF was', 'images or PDFs were')} copied into ${copiedInto}.` : '',
    missing.length ? `Not found, so not copied: ${missing.slice(0, 12).join(', ')}${missing.length > 12 ? ` and ${missing.length - 12} more` : ''}.` : '',
  ].filter(Boolean);
  return { message: `${n} page${n === 1 ? ' is' : 's are'} in ${into}.`, detail: said.join(' '), pages: n };
}
