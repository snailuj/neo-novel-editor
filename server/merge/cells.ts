// How one side of a merge changed the base page, as cells: which paragraphs of the side stand
// for which of the base. A cell is as small as it can be without a guess. Paragraphs are the
// same only letter for letter; words in common only say whether several edited ones can be
// told apart, and where they cannot the whole run is one cell.
import { kin } from './kin.ts';
import { textIn, type Block } from './page.ts';
import { hunks, untouched, type Hunk } from '../../src/hoard/sequence.ts';

export const keyOf = (b: Block) => b.html.trim();
/** A paragraph with nothing in it. It is never a reason to ask the writer anything. */
export const isEmpty = (b: Block) => b.plain && b.words.length === 0 && b.hidden === '';

/** Base blocks lo..hi became the side's blocks `side`; `movedTo` is the block it is now, for one that was only moved. */
export interface Cell { lo: number; hi: number; side: number[]; movedTo?: number }
/** Blocks new on the side, before base block `gap`. They go with the paragraph before them when the writer went on from that. */
export interface Insert { gap: number; items: number[]; goesOn: boolean }
export interface Cells {
  /** The cell of each base block, or null for one that is as it was, or was empty. */
  of: Array<Cell | null>;
  /** Where each base block that is as it was stands on the side, else -1. */
  same: number[];
  inserts: Map<number, Insert>;
}

/** Whether the side's paragraphs are the base's one for one, each edited. */
function oneToOne(base: readonly Block[], side: readonly Block[]): boolean {
  if (base.length !== side.length) return false;
  if (base.length === 1) return true;
  const worded = (list: readonly Block[]) => list.map((b, index) => ({ index, words: b.words, turn: index }));
  const pairs = kin(worded(base), worded(side));
  return pairs.length === base.length && pairs.every(([b, s]) => b === s);
}

/** Whether the side wrote on: each base paragraph is still there with more after its words, and then come new ones. */
const wroteOn = (base: readonly Block[], side: readonly Block[]) => side.length >= base.length
  && base.every((b, i) => b.plain && side[i].plain && textIn(side[i]).startsWith(textIn(b)));

/** What makes a block the same one elsewhere: its text, or for one with none, such as a comment or a rule, all of it. */
const sameAs = (b: Block) => textIn(b) || keyOf(b);

/** Pairs [base index, side index] of blocks taken out in one change and put in by another, with the same text. */
function moves(base: readonly Block[], changes: readonly Hunk<Block>[]): Map<number, number> {
  const putIn = new Map<string, Array<{ h: Hunk<Block>; at: number }>>();
  for (const h of changes) h.items.forEach((b, k) => { if (isEmpty(b) || b.frame) return; const list = putIn.get(sameAs(b)); if (list) list.push({ h, at: h.at + k }); else putIn.set(sameAs(b), [{ h, at: h.at + k }]); });
  const out = new Map<number, number>();
  for (const h of changes) {
    for (let i = h.start; i < h.end; i += 1) {
      const list = isEmpty(base[i]) || base[i].frame ? [] : putIn.get(sameAs(base[i])) ?? [];
      const k = list.findIndex((x) => x.h !== h);
      if (k !== -1) out.set(i, list.splice(k, 1)[0].at);
    }
  }
  return out;
}

export function cellsOf(base: readonly Block[], side: readonly Block[]): Cells {
  const changes = hunks(base.map(keyOf), side, side.map(keyOf));
  const moved = moves(base, changes);
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => from + k);
  const parts = (h: Hunk<Block>) => {
    const movedIn = new Set(moved.values());
    const was = range(h.start, h.end).filter((i) => !isEmpty(base[i]));
    const now = range(h.at, h.at + h.items.length).filter((i) => !isEmpty(side[i]));
    return { was, now, stayed: was.filter((i) => !moved.has(i)), fresh: now.filter((i) => !movedIn.has(i)) };
  };
  const at = (list: readonly number[], from: readonly Block[]) => list.map((i) => from[i]);
  const isRun = ({ stayed, fresh }: ReturnType<typeof parts>) => {
    const [b, s] = [at(stayed, base), at(fresh, side)];
    return b.length > 0 && s.length > 0 && !wroteOn(b, s) && !oneToOne(b, s);
  };
  const out: Cells = { of: new Array(base.length).fill(null), same: untouched(base.length, changes), inserts: new Map() };
  const add = (cell: Cell) => { for (let i = cell.lo; i <= cell.hi; i += 1) out.of[i] = cell; };
  const insert = (gap: number, item: number, goesOn: boolean) => {
    const there = out.inserts.get(gap);
    if (there) there.items.push(item); else out.inserts.set(gap, { gap, items: [item], goesOn });
  };
  for (const h of changes) {
    const p = parts(h);
    const movedOut = () => { for (const i of p.was) if (moved.has(i)) add({ lo: i, hi: i, side: [], movedTo: moved.get(i) }); };
    if (isRun(p)) {
      const [first, last, from, to] = [p.stayed[0], p.stayed[p.stayed.length - 1], p.fresh[0], p.fresh[p.fresh.length - 1]];
      add({ lo: first, hi: last, side: range(from, to + 1) });
      movedOut(); // one of them may stand among the run
      for (let i = h.at; i < h.at + h.items.length; i += 1) if (i < from) insert(h.start, i, false); else if (i > to) insert(last + 1, i, true);
      continue;
    }
    movedOut();
    const paired = new Map<number, number>();
    p.stayed.forEach((b, k) => { const s = p.fresh[k]; add({ lo: b, hi: b, side: s === undefined ? [] : [s] }); if (s !== undefined) paired.set(s, b); });
    let gap = h.start;
    let goesOn = false;
    for (let i = h.at; i < h.at + h.items.length; i += 1) {
      const b = paired.get(i);
      if (b === undefined) insert(gap, i, goesOn); else { gap = b + 1; goesOn = true; }
    }
  }
  return out;
}

/** Takes one of the side's blocks out of what it put in. */
export function drop({ of, inserts }: Cells, item: number): void {
  for (const list of [...[...inserts.values()].map((x) => x.items), ...of.flatMap((c) => (c === null ? [] : [c.side]))]) {
    const k = list.indexOf(item);
    if (k !== -1) { list.splice(k, 1); return; }
  }
}

/** The side's blocks for base blocks lo..hi, with what it put in between them. */
export function sideOf({ of, same, inserts }: Cells, lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let i = lo; i <= hi; i += 1) {
    if (i > lo) out.push(...(inserts.get(i)?.items ?? []));
    const cell = of[i];
    if (cell === null) { if (same[i] !== -1) out.push(same[i]); } else if (cell.lo === i) out.push(...cell.side);
  }
  return out;
}

/** Makes base blocks lo..hi one cell, with all of any cell that begins or ends in there. */
export function joinCells(cells: Cells, lo: number, hi: number): void {
  const [from, to] = [cells.of[lo]?.lo ?? lo, cells.of[hi]?.hi ?? hi];
  const cell: Cell = { lo: from, hi: to, side: sideOf(cells, from, to) };
  for (let i = from; i <= to; i += 1) { cells.of[i] = cell; cells.same[i] = -1; if (i > from) cells.inserts.delete(i); }
}
