// Reading a table back, by its tags and never its lines: the note editor may lay the same
// table out otherwise. A block that is more than one whole table and its callout is not
// read at all, so nothing typed beside it is ever written over. Pure.
import { linkedText, noteHref, pathFrom } from '../html-note.ts';
import { WIKILINK } from '../links.ts';
import type { PageIndex } from '../page-index.ts';
import { attr } from './html.ts';
import { CALLOUT_TITLE } from './render.ts';

/** The cells of a table as their inner HTML. */
export interface Table {
  header: string[];
  rows: string[][];
}

export type Read = { table: Table } | { problem: string };

/** A cell's words: links as [[Name]], whitespace as one space. */
export function readCell(inner: string): string {
  return linkedText(inner.replace(/<br\b[^>]*>|<\/?p\b[^>]*>/gi, ' ')).replace(/\s+/g, ' ').trim();
}

/** The notes a link can lead to. */
export interface Known {
  paths: ReadonlySet<string>;
  index: PageIndex;
}

/** The page the words of a cell or list item first lead to, by a link's address or else by the name it types. */
export function pageOf({ paths, index }: Known, from: string, inner: string): { page: string | null; typed: string } {
  const words = readCell(inner);
  const name: string | undefined = [...words.matchAll(WIKILINK)][0]?.groups?.['target'];
  const link = /<a\b((?:[^>"']|"[^"]*"|'[^']*')*)>/i.exec(inner);
  const to = link ? noteHref(attr(link[1]!, 'href') ?? '') : null;
  const path = to ? pathFrom(from, to.file) : null;
  if (path !== null && paths.has(path)) return { page: path, typed: name ?? words };
  return { page: name === undefined ? null : index.resolveAny(name)?.relpath ?? null, typed: name ?? words };
}

const ATTRS = String.raw`(?:[^>"']|"[^"]*"|'[^']*')*`;
const TABLE = new RegExp(String.raw`^\s*<table\b${ATTRS}>([\s\S]*?)</table\s*>([\s\S]*)$`, 'i');
const PART = new RegExp(String.raw`(</?(?:table|caption|colgroup|col|thead|tbody|tfoot|tr|td|th)\b${ATTRS}>)`, 'i');
const CALLOUT = new RegExp(String.raw`^<blockquote\b[^>]*data-callout="warning"[^>]*>\s*<p\b[^>]*>\s*${CALLOUT_TITLE}\s*</p>(?:(?!</?blockquote)[\s\S])*</blockquote\s*>$`, 'i');

const REMEDY = 'remove what was written between the markers, or empty the block and rerun `librarian tables`';
const BESIDE = `there is something beside the table's cells between the markers -- ${REMEDY}`;

/** The cells of the rows between a table's tags, or null where words or a table sit outside a cell. */
function rowsIn(inside: string): string[][] | null {
  const rows: string[][] = [];
  let open = false;
  for (const [at, part] of inside.split(PART).entries()) {
    if (at % 2 === 0) {
      if (open) rows.at(-1)!.push(rows.at(-1)!.pop()! + part);
      else if (part.trim()) return null;
      continue;
    }
    const [, closing, tag] = /^<(\/?)([a-z]+)/i.exec(part)!;
    const name = tag!.toLowerCase();
    if (name === 'table' || name === 'caption') return null;
    open = !closing && (name === 'td' || name === 'th');
    if (!closing && (name === 'tr' || (open && !rows.length))) rows.push([]);
    if (open) rows.at(-1)!.push('');
  }
  return rows;
}

/** The table a block holds, its callout ignored. */
export function parseTable(block: string): Read {
  const bare = block.replace(/<!--[\s\S]*?-->/g, '');
  const m = TABLE.exec(bare);
  if (!m) return { problem: `${/^\s*<table\b/i.test(bare) ? 'the table between the markers is not closed' : 'the block between the markers is not a table'} -- ${REMEDY}` };
  const after = m[2]!.trim();
  const rows = rowsIn(m[1]!);
  if (rows === null || (after && !CALLOUT.test(after))) return { problem: BESIDE };
  const [header, ...body] = rows;
  if (!header?.length) return { problem: `the table between the markers has no header row -- ${REMEDY}` };
  const odd = body.findIndex((row) => row.length !== header.length);
  if (odd !== -1) return { problem: `row ${odd + 1} of this table has ${body[odd]!.length} cells but the header has ${header.length} -- put the cell back, or empty the block and rerun` };
  return { table: { header, rows: body.map((row) => row.map((c) => c.trim())) } };
}
