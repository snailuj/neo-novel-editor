// What a run may write over. A region is rendered afresh from what was read of it, so
// whatever stands in it that the reading does not hold, and no run wrote, would be lost: a
// comment, a tag's attribute, markup no property can hold, a changed heading, words added
// to the callout. Each is found here, and the region is then left alone. Pure.
import { decode, noteHref, pathFrom, textOf } from '../html-note.ts';
import { WIKILINK } from '../links.ts';
import { type Table, readCell } from './read-table.ts';
import { headerText, isAsWritten, tableHtml } from './render.ts';

/** Something that cannot be written over: where it is in the block, and the words to quote. */
export interface Stray {
  at: number;
  found: string;
  /** What is wrong with them and what to do, where it is not the usual. */
  why?: readonly [what: string, remedy: string];
}

const PART = /<!--[\s\S]*?(?:-->|$)|<(?:[^>"']|"[^"]*"|'[^']*')*>|[^<]+|</g;
const END = /<\/table\s*>/i;

interface Part { at: number; raw: string; same: string }
/** The tags, comments and runs of words of a piece of HTML, the layout between them left out. */
const partsOf = (html: string): Part[] => [...html.matchAll(PART)]
  .map((m) => ({ at: m.index, raw: m[0].trim(), same: m[0].replace(/\s+/g, ' ').trim() }))
  .filter((p) => p.same);

/** Whether two pieces of HTML differ in no more than the layout between their tags. */
export const alike = (a: string, b: string) => partsOf(a).map((p) => p.same).join('') === partsOf(b).map((p) => p.same).join('');

/** A block's table and what stands under it. */
export function halves(block: string): { table: string; under: string } {
  const end = END.exec(block);
  const at = end ? end.index + end[0].length : block.length;
  return { table: block.slice(0, at), under: block.slice(at) };
}

/** Where `has` first departs from `wanted`, or null. */
function departs(has: string, wanted: string): Stray | null {
  const [a, b] = [partsOf(has), partsOf(wanted)];
  const i = a.findIndex((p, n) => p.same !== b[n]?.same);
  return i === -1 ? null : { at: a[i]!.at, found: a[i]!.raw };
}

/** Anything about the table's tags that its writer does not write. */
export const strayTag = (block: string, { header, rows }: Table): Stray | null => departs(halves(block).table, tableHtml(header, rows));

/** Where each cell of a block with only the writer's tags starts, headings first. */
export const cellsAt = (block: string): number[] => [...halves(block).table.matchAll(/<t[hd]>/gi)].map((m) => m.index);

const BREAKS = /<br\s*\/?>|<\/?p>/gi;
const MARKUP = /<[a-z!/?]/i;

/** The first heading that is not its column's own, with the column's. */
export function strayHeading(block: string, { header }: Table, columns: readonly string[]): (Stray & { wanted: string }) | null {
  const i = columns.findIndex((key, n) => MARKUP.test(header[n]!.replace(BREAKS, ' ')) || readCell(header[n]!) !== headerText(key));
  return i === -1 ? null : { at: cellsAt(block)[i]!, found: header[i]!.trim(), wanted: headerText(columns[i]!) };
}

const ANCHOR = /<a href="([^"]*)">([^<]*)<\/a>/g;

/** A link as its file in the library and the words it shows. */
function linkId(from: string, href: string, words: string): string {
  const to = noteHref(decode(href));
  return JSON.stringify([to ? pathFrom(from, to.file) + to.anchor : decode(href), decode(words)]);
}

/**
 * Whether a cell of the note at `from` holds only words, line breaks and links the writer
 * would make of them. `made` is what the writer makes of the cell's own words.
 */
export function onlyWords(inner: string, made: string, from: string): boolean {
  const links = [...made.matchAll(ANCHOR)].map((m) => linkId(from, m[1]!, m[2]!));
  const rest = inner.replace(BREAKS, ' ').replace(ANCHOR, (whole, href: string, words: string) => {
    const i = links.indexOf(linkId(from, href, words));
    if (i === -1) return whole;
    links.splice(i, 1);
    return '';
  });
  return !MARKUP.test(rest);
}

/** The words a page cell shows, a typed [[link]] as what it would show. */
export const pageWords = (inner: string): string => textOf(inner).replace(/^\s*\[\[(?:[^\]|]*\|)?|\]\]\s*$/g, '').trim();

/** The first link in a Topics cell that has words of its own and is not one the note holds: a topic is a page or a name, with no words. */
export function wordedTopic(words: string, held: unknown): string | null {
  const topics = [held].flat();
  return [...words.matchAll(WIKILINK)].find((m) => m.groups!['display'] !== undefined && !topics.includes(m[0]))?.[0] ?? null;
}

const TYPED = /^\[\[([^[\]|#<]*)(?:#[^[\]|<]*)?(?:\|[^[\]<]*)?\]\]$/;

/** Whether a cell is one link to `page`, by address or by a name `find` gives it, and nothing beside it. */
export function soleLink(inner: string, from: string, page: string, find: (name: string) => string | null): boolean {
  const typed = TYPED.exec(inner);
  if (typed) return find(typed[1]!) === page;
  const m = /^<a href="([^"]*)">[^<]*<\/a>$/.exec(inner);
  const to = m ? noteHref(decode(m[1]!)) : null;
  return to !== null && pathFrom(from, to.file) === page;
}

/** What stands under the table and is not what `last`, the last run's own, has there; with no `last`, a callout no run wrote as it is. */
export function strayUnder(block: string, last: string | null): Stray | null {
  const { table, under } = halves(block);
  if (!under.trim() || (last === null && isAsWritten(under))) return null;
  const held = last === null ? '' : halves(last).under;
  if (alike(under, held)) return null;
  const at = held ? departs(under, held)?.at ?? 0 : 0;
  return { at: table.length + at + under.slice(at).search(/\S/), found: textOf(under.slice(at)).replace(/\s+/g, ' ').trim() };
}
