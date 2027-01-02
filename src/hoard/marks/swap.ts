// Where a suggestion that swaps whole paragraphs (a mark with `swap`) stands on the page. The
// paragraphs it would replace count as there only when they are the same letter for letter: no
// paragraph is ever taken for one of them because its words are like theirs. In an ordinary HTML
// note a list item and a heading are paragraphs too.
import type { Mark } from '../../generated/hoard-marks-v1.js';
import { appendLines, isHtmlNote } from '../../librarian/html-note.ts';
import { lettersAndNotes, paragraphHtml, pieces, textOf } from '../html.ts';
import { CONTEXT } from './anchor.ts';

export type SwapMark = Pick<Mark, 'anchor'> & { swap: NonNullable<Mark['swap']> };
/** Paragraphs [at, at + count) of the page would go, and the card's come there. */
export interface Aim {
  how: /** The page has the paragraphs the card would replace. */ 'same' | /** The page has the card's version there. */ 'done';
  at: number;
  count: number;
}

/** A page's paragraphs as a card is held against them. */
export interface PageLetters {
  /** Each with its line breaks and footnotes, which a card must have as the page has them. */
  exact: readonly string[];
  /** Each as an anchor's surroundings quote it: words alone. */
  plain: readonly string[];
}

const flat = (text: string) => text.replace(/\u200b/g, '').replace(/\u00a0/g, ' ');
export const pageLetters = (paragraphs: readonly string[]): PageLetters => ({ exact: paragraphs.map(lettersAndNotes), plain: paragraphs.map((html) => flat(textOf(html))) });

/** A neighbour shorter than this says little, so the one beyond it must read as it did too. */
const SHORT = 8;
/** Letters of a run that stands once on the page and needs no neighbour. */
const ALONE = 40;

/** How much of what stood on one side must still be there: the whole neighbour, as far as the anchor quotes it. */
function neighbour(quoted: string, fromEnd: boolean): number {
  const parts = fromEnd ? quoted.split('\n').reverse() : quoted.split('\n');
  let need = 0;
  let words = 0;
  for (const part of parts) {
    need += part.length + 1;
    words += part.length;
    if (words >= SHORT) break;
  }
  return Math.min(need - 1, quoted.length);
}

/** Where the page has these paragraphs in a row. */
function runs(page: readonly string[], list: readonly string[]): number[] {
  const out: number[] = [];
  for (let at = 0; list.length > 0 && at + list.length <= page.length; at += 1) if (list.every((t, k) => page[at + k] === t)) out.push(at);
  return out;
}

function shared(a: string, b: string, fromEnd: boolean): number {
  let n = 0;
  while (n < a.length && n < b.length && (fromEnd ? a[a.length - 1 - n] === b[b.length - 1 - n] : a[n] === b[n])) n += 1;
  return n;
}

/** Null when the page has neither version. */
export function aim({ exact: page, plain }: PageLetters, { anchor, swap }: SwapMark): Aim | null {
  const [was, card] = [swap.page.map(lettersAndNotes), swap.card.map(lettersAndNotes)];
  const [prefix, suffix] = [flat(anchor.prefix), flat(anchor.suffix)];
  // How much of what stood around it still does, as the anchor has it.
  const around = (at: number, count: number) => {
    const before = `${plain.slice(Math.max(0, at - CONTEXT), at).join('\n')}${at > 0 && count > 0 ? '\n' : ''}`; // an insertion's anchor is at the end of a paragraph
    const after = `${at + count < page.length ? '\n' : ''}${plain.slice(at + count, at + count + CONTEXT).join('\n')}`;
    return [shared(before, prefix, true), shared(after, suffix, false)] as const;
  };
  const best = (places: readonly number[], count: number) => {
    const scored = places.map((at) => { const [p, s] = around(at, count); return { at, score: p + s, far: Math.abs(at - anchor.pIdx) }; });
    return scored.sort((a, b) => b.score - a.score || a.far - b.far)[0]?.at;
  };

  if (was.length === 0) {
    const after = swap.after == null ? -1 : best(runs(page, [lettersAndNotes(swap.after)]).map((i) => i + 1), 0);
    if (after === undefined) return null;
    const at = after === -1 ? 0 : after;
    // The same words may have followed when the card was made, and then they are not the card's.
    const next = suffix.replace(/^\n/, '');
    const others = next !== '' && card.join('\n').slice(0, next.length) === next.slice(0, card.join('\n').length);
    return { how: !others && card.every((t, k) => page[at + k] === t) ? 'done' : 'same', at, count: 0 };
  }
  // A short line reads the same in many places, so what stands around it must say that this is the one: a neighbour still as it was, or there being no other as long.
  const places = runs(page, was);
  const isTheOne = (at: number) => {
    const [p, s] = around(at, was.length);
    const before = prefix === '' ? at === 0 : p >= neighbour(prefix, true);
    // The anchor quotes what follows the first paragraph, which of several is the second.
    const after = was.length === 1 && (suffix === '' ? at + 1 === page.length : s >= neighbour(suffix, false));
    return before || after || (places.length === 1 && was.join('').length >= ALONE);
  };
  const same = best(places.filter(isTheOne), was.length);
  if (same !== undefined) return { how: 'same', at: same, count: was.length };
  // The card's own words count as in the page only where they were asked for: elsewhere they may be others' words that read the same.
  const there = runs(page, card).filter((at) => {
    const [p, s] = around(at, card.length);
    const [whole, end] = [prefix, was.length === 1 ? suffix : ''];
    return (whole !== '' && p === whole.length) || (end !== '' && s === end.length) || (at === anchor.pIdx && (whole === '' || end === ''));
  });
  const done = best(there, card.length);
  return done === undefined ? null : { how: 'done', at: done, count: card.length };
}

export const isSwap = <M extends Mark>(mark: M): mark is M & SwapMark => mark.swap !== undefined;

/** Whether a page's file reads as the card asks already. */
export const hasSwap = (html: string, mark: Mark): boolean => isSwap(mark) && aim(pageLetters(paragraphHtml(html)), mark)?.how === 'done';

const BLOCK_IDS = /(\sdata-(?:block|alias)=)"([^"]*)"/g;
const idsOf = (html: string) => [...html.matchAll(BLOCK_IDS)].flatMap((m) => m[2].split(/\s+/)).filter(Boolean);

/** Paragraphs without the block ids the rest of the page has: an id names one paragraph. */
function withoutTaken(paragraphs: readonly string[], rest: string): string[] {
  const taken = new Set(idsOf(rest));
  return paragraphs.map((p) => p.replace(/^<p[^>]*>/i, (open) => open.replace(BLOCK_IDS, (_all, attr: string, ids: string) => {
    const free = ids.split(/\s+/).filter((id) => id && !taken.has(id));
    for (const id of free) taken.add(id);
    return free.length > 0 ? `${attr}"${free.join(' ')}"` : '';
  })));
}

const P = /<p(?:\s[^>]*)?>[\s\S]*?<\/p>/gi;
const OPEN = /<(p|li|h[1-6])(?:\s[^<>]*)?>\s*$/i;
/** A paragraph of the file with its own tags. In a note one may share them with others, as an item does with the list in it: `tag` is then '', and it cannot be swapped. */
interface Whole { start: number; end: number; tag: string }

function wholes(html: string): Whole[] {
  if (!isHtmlNote(html)) return [...html.matchAll(P)].map((m) => ({ start: m.index, end: m.index + m[0].length, tag: 'p' }));
  const all = pieces(html);
  return all.map(({ start, end }, i) => {
    const open = OPEN.exec(html.slice(all[i - 1]?.end ?? 0, start));
    const close = open && new RegExp(`^\\s*</${open[1]}\\s*>`, 'i').exec(html.slice(end, all[i + 1]?.start));
    return close ? { start: start - open[0].length, end: end + close[0].length, tag: open[1].toLowerCase() } : { start, end, tag: '' };
  });
}

const isItem = (tag: string) => tag === 'li';
const tagOf = (html: string) => /^<([a-z0-9]+)/i.exec(html)?.[1].toLowerCase() ?? '';

/**
 * A page file's HTML with the card's paragraphs in place of the ones they replace, every
 * other byte kept, or null where the page does not have those in a row, or a list would hold
 * a paragraph or a page an item. With `atEnd` they go in after the last paragraph, and none go.
 */
export function swapIn(html: string, mark: SwapMark, atEnd = false): string | null {
  const note = isHtmlNote(html);
  if (note && atEnd) return appendLines(html, mark.swap.card.map((p) => p.replace(/^<li\b/i, '<p').replace(/<\/li\s*>$/i, '</p>')));
  const all = wholes(html);
  const found = atEnd ? { how: 'same', at: all.length, count: 0 } : aim(pageLetters(note ? paragraphHtml(html) : all.map((p) => html.slice(p.start, p.end))), mark);
  if (found?.how !== 'same') return null;
  const gone = all.slice(found.at, found.at + found.count);
  const beside = gone.length > 0 ? gone : all.slice(Math.max(0, found.at - 1)).slice(0, 1);
  if (note && (beside.some((p) => p.tag === '') || mark.swap.card.some((p) => isItem(tagOf(p)) !== isItem(beside[0]?.tag ?? '')))) return null;
  const between = (i: number) => (all[i] && all[i + 1] ? html.slice(all[i].end, all[i + 1].start) : '');
  for (let i = found.at; i < found.at + found.count - 1; i += 1) if (between(i).trim() !== '') return null;
  const gap = note ? '\n' : /^\s*$/.test(between(0)) ? between(0) : ''; // what the file has between two paragraphs, such as a new line
  const card = withoutTaken(mark.swap.card, gone.length > 0 ? html.slice(0, gone[0].start) + html.slice(gone.at(-1)!.end) : html);
  const put = (from: number, to: number, text: string) => html.slice(0, from) + text + html.slice(to);
  if (gone.length > 0 && card.length > 0) return put(gone[0].start, gone.at(-1)!.end, card.join(gap));
  if (gone.length > 0) return put(gone[0].start, gone.at(-1)!.end + (/^\s*/.exec(html.slice(gone.at(-1)!.end))![0].length), '');
  if (found.at > 0) return put(all[found.at - 1].end, all[found.at - 1].end, card.map((p) => gap + p).join(''));
  return all.length > 0 ? put(all[0].start, all[0].start, card.map((p) => p + gap).join('')) : `${html}${card.join('')}`;
}

/** The page's paragraphs once the card's stand there. */
export const swapped = <T>(page: readonly T[], { at, count }: Aim, card: readonly T[]): T[] => [...page.slice(0, at), ...card, ...page.slice(at + count)];
