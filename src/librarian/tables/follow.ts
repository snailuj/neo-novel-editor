// One note's row in the tables of a page, brought up to that note as it now stands, for a window
// that has just changed the note's status and cannot run the librarian. Only the cells of what
// such a change writes are touched: the status, and the day. A table that was as a run stamped it
// is stamped again, or the next run would find a changed cell in it and take that for a word of
// the writer's, to be written into the note or asked about. One with a word typed in it keeps its
// stamp, for that word is still to be read. Pure.
import { noteProperties } from '../html-note.ts';
import type { Change } from '../../note-editor/patch.ts';
import { cellHtml, valueText } from './render.ts';
import { halves } from './placed.ts';
import { parseTable, readCell } from './read-table.ts';
import { type Region, findRegions } from './spec.ts';
import { digestOf } from './stamp.ts';

export interface Followed {
  /** The page the tables are on. */
  path: string;
  /** The note that changed, and its text now. */
  page: string;
  note: string;
  /** The keys a spec may name. */
  vocabulary: readonly string[];
  /** The note that a cell of the page column leads to, or null. */
  pageAt(cell: string): string | null;
}

const STATUS = 'draft_status';
const KEYS: readonly string[] = [STATUS, 'modified'];
const CELL = /<(t[hd])>([\s\S]*?)<\/\1>/gi;
const lf = (text: string) => text.replace(/\r\n/g, '\n');

/** What each cell of a region holds, headings first, and where; null for one that no run may write in. */
function cellsOf(html: string, { spec, pending, start, end }: Region): { from: number; to: number; inner: string }[] | null {
  if (!spec || pending || !spec.columns.includes('page') || !spec.columns.includes(STATUS)) return null;
  const block = html.slice(start, end);
  const read = parseTable(lf(block));
  if (!('table' in read) || read.table.header.length !== spec.columns.length) return null;
  const cells = [...halves(block).table.matchAll(CELL)].map((m) => {
    const from = start + m.index + m[1]!.length + 2;
    return { from, to: from + m[2]!.length, inner: m[2]! };
  });
  // a cell whose tag says more than a run writes is not found, and then no place is certain
  return cells.length === (read.table.rows.length + 1) * spec.columns.length ? cells : null;
}

function inRegion(html: string, region: Region, { path, page, pageAt }: Followed, words: ReadonlyMap<string, string>): Change[] {
  const cells = cellsOf(html, region) ?? [];
  const columns = region.spec?.columns ?? [];
  const changes = cells.flatMap(({ from, to, inner }, i): Change[] => {
    const text = words.get(columns[i % columns.length]!);
    const row = i - (i % columns.length);
    if (row === 0 || text === undefined || readCell(inner) === text || pageAt(cells[row + columns.indexOf('page')]!.inner) !== page) return [];
    return [{ from, to, insert: cellHtml(text, { path, find: () => null }) }];
  });
  const { start, end, close, digest } = region;
  if (!changes.length || digest === null || digestOf(lf(html.slice(start, end))) !== digest) return changes;
  const block = changes.reduceRight((out, c) => out.slice(0, c.from - start) + c.insert + out.slice(c.to - start), html.slice(start, end));
  const at = html.indexOf(digest, close);
  return [...changes, { from: at, to: at + digest.length, insert: digestOf(lf(block)) }];
}

/** What brings the rows of a note up to it, in every table of the page that has its status; none where they are, or no table can take it. */
export function followNote(html: string, one: Followed): Change[] {
  const held = noteProperties(one.note);
  const words = new Map(KEYS.map((key) => [key, valueText(held[key])]));
  return findRegions(html, one.vocabulary).regions.flatMap((region) => inRegion(html, region, one, words));
}

/** Whether a table that holds a place in the page can take a change to the status of a note in it. */
export const takesStatus = (html: string, place: number, vocabulary: readonly string[]): boolean =>
  findRegions(html, vocabulary).regions.some((region) => region.start <= place && place < region.end && cellsOf(html, region) !== null);
