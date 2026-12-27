// What the window that turns a page into a book shows for each choice the writer can make in
// it: which rows are ticked, how the parts stand, what goes in the book and what changes on the
// way. The ticks are the chapters' alone: a part's box follows from the chapters below it. Pure.
import { rowsAt, sectionsAt, type Page, type Row, type Section } from './page.ts';

/** A page split at one heading level: null is the page as one chapter. */
export interface Outline {
  page: Page;
  level: number | null;
  /** In the page's order. Their words are only a guide here: they change with the picks. */
  rows: Row[];
}

export interface ShownRow {
  id: string;
  kind: Row['kind'];
  title: string | null;
  /** Where a row with no heading stands: the whole page, before a part's first chapter, or a part's only words. */
  untitled: 'page' | 'before' | 'alone';
  /** How many parts it is in. */
  depth: number;
  /** 'never' for a row that cannot go in a book. */
  box: 'on' | 'off' | 'mixed' | 'never';
  refused: Row['refused'];
  /** A part's are those of the chapters below it. */
  words: number;
}

export interface Changes { headings: number; callouts: number; links: number; lists: number; footnotes: number; /** A list among them is numbered. */ numbered: boolean }

export interface View {
  rows: ShownRow[];
  /** What the converter takes: the ticked chapters, and the parts they are in. */
  picked: Set<string>;
  totals: { chapters: number; parts: number; words: number; /** Chapters that stay on the page only. */ left: number };
  changes: Changes;
}

type Ticks = ReadonlySet<string>;

export const outlineOf = (page: Page, level: number | null): Outline => ({ page, level, rows: rowsAt(page, level) });

const sum = <T>(of: readonly T[], n: (one: T) => number) => of.reduce((total, one) => total + n(one), 0);

/** The parts a row is in, the nearest first. */
function partsOf(byId: ReadonlyMap<string, Row>, row: Row): Row[] {
  const out: Row[] = [];
  for (let up = row.under === null ? undefined : byId.get(row.under); up; up = up.under === null ? undefined : byId.get(up.under)) out.push(up);
  return out;
}

const indexed = (rows: readonly Row[]) => new Map(rows.map((r) => [r.id, r]));
const below = (rows: readonly Row[], part: Row) => {
  const byId = indexed(rows);
  return rows.filter((r) => r.kind === 'chapter' && partsOf(byId, r).includes(part));
};
const canTick = (row: Row) => row.kind === 'chapter' && !row.refused;

export function startingTicks(o: Outline): Set<string> {
  return new Set(o.rows.filter((r) => canTick(r) && r.startsTicked).map((r) => r.id));
}

function boxOf(rows: readonly Row[], ticks: Ticks, row: Row): ShownRow['box'] {
  if (row.refused) return 'never';
  if (row.kind === 'chapter') return ticks.has(row.id) ? 'on' : 'off';
  const can = below(rows, row).filter(canTick);
  if (!can.length) return 'never';
  const on = can.filter((r) => ticks.has(r.id)).length;
  return on === can.length ? 'on' : on ? 'mixed' : 'off';
}

/** The ticks once a row's box is pressed. A part fills first, so a mixed one goes on. */
export function toggled(o: Outline, ticks: Ticks, id: string): Set<string> {
  const row = o.rows.find((r) => r.id === id);
  const box = row ? boxOf(o.rows, ticks, row) : 'never';
  const now = new Set(ticks);
  if (!row || box === 'never') return now;
  for (const r of row.kind === 'chapter' ? [row] : below(o.rows, row).filter(canTick)) {
    if (box === 'on') now.delete(r.id);
    else now.add(r.id);
  }
  return now;
}

function changesOf(rows: readonly Row[], sections: readonly Section[]): Changes {
  const units = sections.flatMap((s) => s.units);
  const callouts = units.filter((u) => u.t === 'callout').length;
  return {
    callouts,
    // the converter counts both as flags, and only one of them is a heading
    headings: sum(rows, (r) => r.changes.flags) - callouts,
    links: sum(rows, (r) => r.changes.links),
    lists: sum(rows, (r) => r.changes.lists),
    footnotes: sum(rows, (r) => r.changes.footnotes),
    numbered: units.some((u) => u.t === 'line' && /^\d/.test(u.marker)),
  };
}

export function viewOf(o: Outline, ticks: Ticks): View {
  const byId = indexed(o.rows);
  const ticked = o.rows.filter((r) => canTick(r) && ticks.has(r.id));
  const picked = new Set(ticked.flatMap((r) => [r, ...partsOf(byId, r)]).filter((r) => !r.refused).map((r) => r.id));
  // a footnote's words go where a picked chapter refers to it, so the counts wait for the picks
  const rows = rowsAt(o.page, o.level, picked);
  const inBook = rows.filter((r) => picked.has(r.id));
  const chapters = rows.filter((r) => r.kind === 'chapter');
  return {
    rows: rows.map((r) => ({
      id: r.id, kind: r.kind, title: r.title, refused: r.refused,
      untitled: o.level === null ? 'page' : chapters.some((c) => c.title !== null && c.under === r.under) ? 'before' : 'alone',
      depth: partsOf(byId, r).length,
      box: boxOf(o.rows, ticks, byId.get(r.id)!),
      words: r.kind === 'part' ? sum(below(rows, r), (c) => c.words) : r.words,
    })),
    picked,
    totals: {
      chapters: ticked.length, parts: picked.size - ticked.length,
      words: sum(inBook, (r) => r.words), left: chapters.length - ticked.length,
    },
    changes: changesOf(inBook, sectionsAt(o.page, o.level).filter((s) => picked.has(s.id))),
  };
}

/** Each row with a name that a later reading of the page can find it by: its part's, its own, and which of that name it is. */
function named(rows: readonly Row[]): Map<string, Row> {
  const byId = indexed(rows);
  const seen = new Map<string, number>();
  return new Map(rows.map((r) => {
    const name = JSON.stringify([...partsOf(byId, r).map((p) => p.title), r.kind, r.title]);
    const n = seen.get(name) ?? 0;
    seen.set(name, n + 1);
    return [`${name} ${n}`, r];
  }));
}

/** The ticks for a page read again: a chapter still there keeps its own, a new one starts as it would. */
export function carried(before: Outline, ticks: Ticks, after: Outline): Set<string> {
  const had = named(before.rows);
  const out = new Set<string>();
  for (const [name, row] of named(after.rows)) {
    const was = had.get(name);
    if (canTick(row) && (was && canTick(was) ? ticks.has(was.id) : row.startsTicked)) out.add(row.id);
  }
  return out;
}
