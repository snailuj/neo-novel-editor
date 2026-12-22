// Sorting what differs between a region's cells and the vault. Only the last run's own
// write, recovered from git, tells a cell the writer changed from a note that moved under it.
// Ported from hoard's tables/reconcile.py. Pure: it stages writes and makes none.
import { type Frontmatter, isMapping } from '../frontmatter.ts';
import { pageName } from '../links.ts';
import { LIST_KEYS } from '../note-props.ts';
import { PyDate } from '../py.ts';
import { matches } from './query.ts';
import { LIST_SEP, UNATTRIBUTED, valueText } from './render.ts';
import type { Spec } from './spec.ts';

/** A table as read: the keys of its columns, and each row's page and words. */
export interface Grid {
  columns: string[];
  rows: {
    /** The page the first cell leads to; null for one that leads nowhere. */
    page: string | null;
    /** What that cell's link names, to quote when it leads nowhere. */
    typed: string;
    cells: string[];
  }[];
}

/** A row as the vault would render it now. */
export interface Generated {
  relpath: string;
  fm: Frontmatter;
  cells: string[];
}

/** One write to a note that a cell asks for, or one refused with the reason. */
export interface SourceEdit {
  relpath: string;
  key: string;
  value: string | string[];
  old: string;
  /** Every region that asked for it, as page:line. */
  origins: string[];
  refused: string | null;
}

export interface Region {
  current: Grid;
  generated: Generated[];
  spec: Spec;
  origin: string;
  hostFm: Frontmatter;
  /** The table the last run wrote, or null where git has none. */
  base: Grid | null;
  /** The vault values its callout recorded, by `page\0key`. */
  baseVault: ReadonlyMap<string, string>;
  /** The cells that run could not attribute, as it left them, by `page\0key`. */
  unattributed: ReadonlyMap<string, string>;
}

export interface Reconciled {
  edits: SourceEdit[];
  findings: string[];
  /** False where the rows do not line up: the region is then left as it is. */
  renderable: boolean;
}

function twice(rows: readonly (string | null)[]): string[] {
  return [...new Set(rows.filter((page, i): page is string => page !== null && rows.indexOf(page) !== i))].sort();
}

/** Why the rows of a table cannot be matched to the vault's, if they cannot. */
function misalignment({ current, generated, spec }: Region): string[] {
  if (current.columns.length !== spec.columns.length) {
    return ['UNCLASSIFIABLE: this table has a different number of columns than the spec declares -- put the columns back, or empty the block and rerun `librarian tables`'];
  }
  if (!spec.columns.includes('page')) return ['UNCLASSIFIABLE: this table\'s spec has no `page` column, so rows have no identity to reconcile against -- add `page` to `columns` and rerun'];
  const here = current.rows.map((r) => r.page);
  const there = generated.map((r) => r.relpath);
  return [
    ...current.rows.filter((r) => r.page === null)
      .map((r) => `UNRESOLVABLE: the row for \`${r.typed}\` does not resolve to any page in the vault -- fix the link, or remove the row and rerun \`librarian tables\``),
    ...twice(here).map((page) => `UNCLASSIFIABLE: two rows in this table resolve to the same page \`${page}\` -- remove one, or empty the block and rerun`),
    ...here.filter((page): page is string => page !== null && !there.includes(page)).sort()
      .map((page) => `UNCLASSIFIABLE: the row for \`[[${pageName(page)}]]\` was added by hand and the generator does not recognise it -- remove the row, or add the note to this table's \`where\` filter`),
    ...there.filter((page) => !here.includes(page)).sort()
      .map((page) => `UNCLASSIFIABLE: the row for \`[[${pageName(page)}]]\` was removed by hand but the note still matches this table's filter -- add the row back, or narrow the filter`),
  ];
}

/**
 * What the last run held for one cell: the vault value its callout recorded, else its cell.
 * A cell it could not attribute has none while it still reads as that run left it, or the
 * next run would take words nobody typed for an edit and write them into the note.
 */
function lastWritten({ base, baseVault, unattributed }: Region, page: string, key: string, now: string): string | null {
  const column = base?.columns.indexOf(key) ?? -1;
  const row = column === -1 ? undefined : base!.rows.find((r) => r.page === page);
  const ids = [`${page}\0${key}`, `${pageName(page)}\0${key}`];
  if (!row || ids.some((id) => unattributed.has(id) && valueText(unattributed.get(id)) === now)) return null;
  return ids.map((id) => baseVault.get(id)).find((v) => v !== undefined) ?? row.cells[column]!;
}

/** The shape a write to `key` would take, from the note's own value first; or why it takes none. */
function shapeOf(key: string, held: unknown, typed: string): { list: boolean } | { not: string } {
  if (Array.isArray(held)) return { list: true };
  if (typeof held === 'number') return { not: 'is a number' };
  if (held instanceof PyDate) return { not: 'is a date' };
  if (isMapping(held)) return { not: 'has no text or list form this run writes' };
  if (typeof held === 'string') return { list: false };
  // nothing held: a project or setting is a list once it names two
  return { list: LIST_KEYS.has(key) && (!['project', 'setting'].includes(key) || typed.includes(LIST_SEP)) };
}

/** Why a cell the writer changed is not written, or null. */
function refusalOf(key: string, held: unknown, now: string, vault: string, last: string | null): string | null {
  if (last === null) return `${UNATTRIBUTED} of this region could be recovered, so this cell cannot be attributed to your edit or to the vault moving -- fix the note directly, or rerun with the vault's full git history available`;
  if (vault !== last) return `CONFLICT: the note's \`${key}\` and this table's \`${key}\` cell have both changed since the last write, so there is no way to tell which is right -- check the note, set the cell to match, and rerun \`librarian tables\``;
  if (now === '') return 'UNCLASSIFIABLE: the cell was cleared, and clearing could mean removing the key or setting it empty -- type the value you want, or remove the key in the note directly';
  const shape = shapeOf(key, held, now);
  if ('not' in shape) return `UNCLASSIFIABLE: the note's current value ${shape.not}, so this run never guesses at the type -- edit the note's properties directly`;
  const joined = shape.list && Array.isArray(held) ? held.find((v) => String(v).includes(LIST_SEP)) : undefined;
  return joined === undefined ? null : `UNCLASSIFIABLE: the note's \`${key}\` already contains an element with \`${LIST_SEP.trim()}\` in it (\`${String(joined)}\`), so the cell cannot be split back into the list it came from -- edit the note's properties directly`;
}

/** The edit one cell asks for, or null where the writer did not change it. */
function editOf(region: Region, row: Generated, column: number, now: string): SourceEdit | null {
  const key = region.spec.columns[column]!;
  const vault = row.cells[column]!;
  if (now === vault) return null;
  const last = lastWritten(region, row.relpath, key, now);
  if (now === last) return null;
  const held = row.fm[key] ?? null;
  const shape = shapeOf(key, held, now);
  const value = 'list' in shape && shape.list && now !== '' ? now.split(LIST_SEP).map((part) => part.trim()) : now;
  return { relpath: row.relpath, key, value, old: vault, origins: [region.origin], refused: refusalOf(key, held, now, vault, last) };
}

/** Diffs a region's cells against the vault's and the last run's. */
export function reconcileRegion(region: Region): Reconciled {
  const problems = misalignment(region);
  if (problems.length) return { edits: [], findings: problems, renderable: false };
  const { spec, current, generated, hostFm, origin } = region;
  const byPage = new Map(current.rows.map((r) => [r.page, r.cells]));
  const edits: SourceEdit[] = [];
  const findings: string[] = [];
  for (const row of [...generated].sort((a, b) => (a.relpath < b.relpath ? -1 : 1))) {
    for (const [column, key] of spec.columns.entries()) {
      const edit = key === 'page' ? null : editOf(region, row, column, byPage.get(row.relpath)![column]!);
      if (!edit) continue;
      edits.push(edit);
      if (edit.refused !== null) findings.push(edit.refused);
      else if (!matches({ ...row.fm, [key]: edit.value }, spec.where, hostFm)) {
        findings.push(`DEPARTED: \`${row.relpath}\` no longer matches ${origin}'s \`where\` filter once \`${key}\` is written -- the edit is applied and the row leaves this table on the next render`);
      }
    }
  }
  return { edits, findings, renderable: true };
}

const shown = (value: string | string[]) => (typeof value === 'string' ? value : value.join(LIST_SEP));

/** One record for each write the tables ask for; two values for one property write neither. */
export function mergeEdits(edits: readonly SourceEdit[]): { edits: SourceEdit[]; findings: string[] } {
  const byIdentity = new Map<string, SourceEdit>();
  for (const edit of edits) {
    const identity = JSON.stringify([edit.relpath, edit.key, edit.value]);
    const held = byIdentity.get(identity);
    if (held) held.origins = [...new Set([...held.origins, ...edit.origins])].sort();
    else byIdentity.set(identity, { ...edit, origins: [...new Set(edit.origins)].sort() });
  }
  const merged = [...byIdentity.values()].sort((a, b) => (`${a.relpath}\0${a.key}\0${a.origins[0]}` < `${b.relpath}\0${b.key}\0${b.origins[0]}` ? -1 : 1));
  const findings: string[] = [];
  for (const rivals of Map.groupBy(merged.filter((e) => e.refused === null), (e) => `${e.relpath}\0${e.key}`).values()) {
    if (rivals.length < 2) continue;
    const origins = [...new Set(rivals.flatMap((e) => e.origins))].sort();
    const { relpath, key } = rivals[0]!;
    const message = `${origins[0]}: CONFLICT -- \`${relpath}\`'s \`${key}\` was set to two different values in two tables (${rivals.map((e) => `\`${shown(e.value)}\``).join(', ')}); neither is written. Regions: ${origins.join(', ')}. Pick one value, edit both tables to match, and rerun.`;
    for (const edit of rivals) edit.refused = message;
    findings.push(message);
  }
  return { edits: merged, findings };
}
