// The things a cursor can step over inside a run: characters, references,
// atoms, and the markup that is hidden between them.

import { findClusterBreak } from '@codemirror/state';
import type { Elem, Model, Range, Run } from './model.ts';
import { WIKI } from './wiki.ts';

/** tag and hidden take no space on screen; the rest is one thing the eye sees. */
export type PieceKind = "tag" | "hidden" | "entity" | "atom" | "space" | "break";

export interface Piece extends Range {
  kind: PieceKind;
  elem?: Elem;
}

const isHidden = (p: Piece): boolean => p.kind === "tag" || p.kind === "hidden";

const cache = new WeakMap<Run, Piece[]>();

/** Every stretch of a run that is not plain text, in order. */
export function pieces(model: Model, run: Run): Piece[] {
  const known = cache.get(run);
  if (known) return known;
  const marked: Piece[] = [];
  for (const elem of run.inlines) {
    if (elem.role === "atom" || elem.isVoid) marked.push({ from: elem.from, to: elem.to, kind: "atom", elem });
    else {
      marked.push({ from: elem.from, to: elem.openTo, kind: "tag", elem });
      if (elem.to > elem.closeFrom) marked.push({ from: elem.closeFrom, to: elem.to, kind: "tag", elem });
    }
  }
  for (const c of model.comments) if (c.from >= run.from && c.to <= run.to) marked.push({ ...c, kind: "hidden" });
  marked.sort((a, b) => a.from - b.from);
  const out: Piece[] = [];
  let at = run.from;
  for (const piece of [...marked, { from: run.to, to: run.to, kind: "hidden" as const }]) {
    if (piece.from < at) continue;
    textPieces(model.source, at, piece.from, run.pre, out);
    if (piece.to > piece.from) out.push(piece);
    at = piece.to;
  }
  cache.set(run, out);
  return out;
}

function textPieces(source: string, from: number, to: number, pre: boolean, out: Piece[]): void {
  const pattern = pre
    ? /(&(?:#\d+|#[xX][\da-fA-F]+|[a-zA-Z][a-zA-Z\d]*);)|(\r\n)/g
    : /(&(?:#\d+|#[xX][\da-fA-F]+|[a-zA-Z][a-zA-Z\d]*);)|([ \t\r\f]*\n[ \t\r\n\f]*)/g;
  for (const m of source.slice(from, to).matchAll(pattern)) {
    const start = from + m.index;
    out.push({ from: start, to: start + m[0].length, kind: m[1] ? "entity" : pre ? "break" : "space" });
  }
}

/** The next visible thing at or after `pos` within the run. */
export function nextUnit(model: Model, run: Run, pos: number): Range | null {
  const list = pieces(model, run);
  let at = list.find((p) => p.from < pos && pos < p.to)?.from ?? pos;
  while (at < run.to) {
    const here = list.find((p) => p.from === at);
    if (here && isHidden(here)) {
      at = here.to;
      continue;
    }
    if (here) return { from: at, to: here.to };
    const stop = list.find((p) => p.from > at)?.from ?? run.to;
    return { from: at, to: at + findClusterBreak(model.source.slice(at, stop), 0) };
  }
  return null;
}

/** The visible thing ending at or before `pos` within the run. */
export function prevUnit(model: Model, run: Run, pos: number): Range | null {
  const list = pieces(model, run);
  let at = list.find((p) => p.from < pos && pos < p.to)?.to ?? pos;
  while (at > run.from) {
    const here = list.find((p) => p.to === at);
    if (here && isHidden(here)) {
      at = here.from;
      continue;
    }
    if (here) return { from: here.from, to: at };
    const start = list.findLast((p) => p.to < at)?.to ?? run.from;
    return { from: start + findClusterBreak(model.source.slice(start, at), at - start, false), to: at };
  }
  return null;
}

/** True when nothing in the run can be seen. */
export const isBlank = (model: Model, run: Run): boolean => nextUnit(model, run, run.from) === null;

export function runAt(model: Model, pos: number): Run | null {
  return model.runs.find((r) => r.from <= pos && pos <= r.to) ?? null;
}

export function runBefore(model: Model, pos: number): Run | null {
  return model.runs.findLast((r) => r.to <= pos) ?? null;
}

export function runAfter(model: Model, pos: number): Run | null {
  return model.runs.find((r) => r.from >= pos) ?? null;
}

/** Elements around a position inside a run, outermost first. */
export function openAt(run: Run, pos: number): Elem[] {
  return run.inlines.filter((e) => e.role === "inline" && !e.isVoid && e.openTo <= pos && pos <= e.closeFrom);
}

/**
 * The stretch a position may not sit inside, if it is in one: cutting a tag,
 * reference or line end in two would break the file. Looks only at what is
 * near, because every keystroke asks.
 */
function solidAt(model: Model, pos: number): Range | null {
  const inside = (r: Range) => r.from < pos && pos < r.to;
  for (const e of model.elements) {
    if (e.from >= pos || e.to <= pos) continue;
    if (e.role === "atom" || e.isVoid) return e;
    if (pos < e.openTo) return { from: e.from, to: e.openTo };
    if (pos > e.closeFrom) return { from: e.closeFrom, to: e.to };
  }
  const run = model.runs.find(inside);
  const found = (run && pieces(model, run).find(inside)) || model.comments.find(inside) || model.blocks.find(inside);
  if (found) return found;
  return model.source.startsWith("\r\n", pos - 1) ? { from: pos - 1, to: pos + 1 } : null;
}

/** Moves a position out of a tag, reference or other whole thing. */
export function snap(model: Model, pos: number, dir: -1 | 1): number {
  let at = Math.max(model.body.from, Math.min(model.body.to, pos));
  for (let unit = solidAt(model, at); unit; unit = solidAt(model, at)) at = dir < 0 ? unit.from : unit.to;
  const code = model.source.charCodeAt(at);
  return code >= 0xdc00 && code <= 0xdfff ? at + dir : at;
}

/** An anchor with nowhere to go is not a link: typing treats it as any other formatting. */
export const isLink = (elem: Elem): boolean => elem.tag === WIKI || (elem.tag === "a" && elem.attrs["href"] !== undefined);

export interface Edge {
  link: Elem;
  /** The right-hand edge; otherwise the left. */
  end: boolean;
}

/** The link that shows nothing between `pos`, inside it, and one of its ends. */
export function linkEdge(model: Model, pos: number): Edge | null {
  const run = runAt(model, pos);
  const link = run && openAt(run, pos).find(isLink);
  if (!link) return null;
  const next = nextUnit(model, run, pos);
  if (!next || next.from >= link.closeFrom) return { link, end: true };
  const before = prevUnit(model, run, pos);
  return !before || before.to <= link.openTo ? { link, end: false } : null;
}

/** A link's inner edge looks the same as the place just outside it, which is where new text goes. */
export function outsideLink(model: Model, pos: number): number {
  const edge = linkEdge(model, pos);
  return edge ? (edge.end ? edge.link.to : edge.link.from) : pos;
}

/** True when nothing can be seen between two positions, so a caret at either looks the same. */
export function sameSpot(model: Model, a: number, b: number): boolean {
  const run = runAt(model, a);
  return !!run && run === runAt(model, b) && nextUnit(model, run, a)?.from === nextUnit(model, run, b)?.from;
}

/** The link whose words are exactly what can be seen of [from, to). */
export function linkOfWords(model: Model, from: number, to: number): Elem | null {
  const run = runAt(model, from);
  if (!run || to > run.to) return null;
  const first = nextUnit(model, run, from);
  const last = prevUnit(model, run, to);
  if (!first || !last) return null;
  const holds = (e: Elem) => e.openTo <= first.from && last.to <= e.closeFrom;
  const whole = (e: Elem) => sameSpot(model, e.openTo, first.from) && prevUnit(model, run, e.closeFrom)?.to === last.to;
  return run.inlines.find((e) => isLink(e) && holds(e) && whole(e)) ?? null;
}

/**
 * Where text put over [from, to) starts: among a link's words when they are all it replaces,
 * and otherwise outside a link whose right edge the range only touches.
 */
export function overStart(model: Model, from: number, to: number): number {
  const words = linkOfWords(model, from, to);
  if (words) return Math.max(from, words.openTo);
  const edge = linkEdge(model, from);
  return edge?.end ? edge.link.to : from;
}
