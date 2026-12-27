// Bold, italic, strike, code and links: putting them on and taking them off
// without ever crossing another element's tags.

import { splitPoint, type Wrap } from './edits.ts';
import { closeTag, openTag, openWithoutId } from './markup.ts';
import type { Elem, Model, Run } from './model.ts';
import type { Patch } from './patch.ts';
import { isLink, nextUnit, openAt, prevUnit, runAt } from './units.ts';
import { isBareWiki, WIKI } from './wiki.ts';

export type MarkName = "bold" | "italic" | "strike" | "code" | "link";

interface Mark {
  tag: string;
  names: string[];
}

export const MARKS: Record<MarkName, Mark> = {
  bold: { tag: "strong", names: ["strong", "b"] },
  italic: { tag: "em", names: ["em", "i"] },
  strike: { tag: "s", names: ["s", "del", "strike"] },
  code: { tag: "code", names: ["code"] },
  link: { tag: "a", names: ["a", WIKI] },
};

const markOfTag = (tag: string): Mark | undefined => Object.values(MARKS).find((m) => m.tag === tag);

export const enclosing = (run: Run, pos: number, mark: Mark): Elem | undefined => openAt(run, pos).find((e) => mark.names.includes(e.tag));

/** The link the cursor is in, or has just left: it never rests on a link's inner right edge. */
export const linkAtCursor = (run: Run, pos: number): Elem | undefined =>
  enclosing(run, pos, MARKS.link) ?? run.inlines.find((e) => isLink(e) && e.to === pos);

/** True when something visible lies in [from, to). */
const sees = (model: Model, run: Run, from: number, to: number): boolean => {
  const unit = nextUnit(model, run, from);
  return !!unit && unit.from < to;
};

/** Close and reopen everything inside `outer` at `pos`, leaving a gap outside it. */
function around(model: Model, run: Run, outer: Elem, pos: number): { close: string; open: string } {
  const inner = openAt(run, pos).filter((e) => e.from >= outer.openTo && e.to <= outer.closeFrom);
  return {
    close: inner.map(closeTag).reverse().join("") + `</${outer.tag}>`,
    open: openWithoutId(model, outer) + inner.map((e) => openWithoutId(model, e)).join(""),
  };
}

export function removeMark(model: Model, patch: Patch, run: Run, a: number, b: number, mark: Mark): void {
  for (const elem of run.inlines) {
    if (!mark.names.includes(elem.tag) || elem.closeFrom <= a || elem.openTo >= b) continue;
    if (a > elem.openTo && sees(model, run, elem.openTo, a)) {
      const gap = around(model, run, elem, splitPoint(model, run, a));
      patch.insert(splitPoint(model, run, a), gap.close + gap.open.slice(openWithoutId(model, elem).length));
    } else patch.delete(elem.from, elem.openTo);
    if (b < elem.closeFrom && sees(model, run, b, elem.closeFrom)) {
      const at = splitPoint(model, run, b);
      const gap = around(model, run, elem, at);
      patch.insert(at, gap.close.slice(0, gap.close.length - `</${elem.tag}>`.length) + gap.open);
    } else patch.delete(elem.closeFrom, elem.to);
  }
}

/** The stretches of [a, b] that hold whole elements only, so each can be wrapped. */
function balancedParts(run: Run, a: number, b: number): [number, number][] {
  const cuts: [number, number][] = [];
  for (const e of run.inlines) {
    if (e.role !== "inline" || e.isVoid) continue;
    const startsInside = e.from >= a && e.openTo <= b;
    const endsInside = e.closeFrom >= a && e.to <= b;
    if (startsInside && !endsInside) cuts.push([e.from, e.openTo]);
    if (endsInside && !startsInside) cuts.push([e.closeFrom, e.to]);
  }
  const out: [number, number][] = [];
  let at = a;
  for (const [from, to] of cuts.sort((x, y) => x[0] - y[0])) {
    out.push([at, from]);
    at = to;
  }
  out.push([at, b]);
  return out.filter(([from, to]) => to > from);
}

/** A [[Name]]'s words are its name, so a format takes all of a name it takes any of. */
export function wholeNames(run: Run, a: number, b: number): [number, number] {
  const cut = run.inlines.filter((e) => isBareWiki(e) && a < e.closeFrom && b > e.openTo);
  return [Math.min(a, ...cut.map((e) => e.from)), Math.max(b, ...cut.map((e) => e.to))];
}

export function addMark(model: Model, patch: Patch, run: Run, a: number, b: number, mark: Mark, open = `<${mark.tag}>`): void {
  const [start, end] = mark === MARKS.link ? [a, b] : wholeNames(run, a, b);
  for (const [from, to] of balancedParts(run, start, end)) {
    if (!sees(model, run, from, to) || run.inlines.some((e) => mark.names.includes(e.tag) && e.openTo <= from && to <= e.closeFrom)) continue;
    for (const e of run.inlines) {
      if (!mark.names.includes(e.tag) || e.from < from || e.to > to) continue;
      patch.delete(e.from, e.openTo);
      patch.delete(e.closeFrom, e.to);
    }
    const plain = open === `<${mark.tag}>`;
    const before = plain ? run.inlines.find((e) => e.tag === mark.tag && e.to === from && openTag(model, e) === open) : undefined;
    const after = plain ? run.inlines.find((e) => e.from === to && openTag(model, e) === open) : undefined;
    // Touching an element of the same kind extends it.
    if (before) patch.delete(before.closeFrom, before.to);
    else patch.insert(from, open);
    if (after) patch.delete(after.from, after.openTo);
    else patch.insert(to, `</${mark.tag}>`);
  }
}

/** The word around a position, if the position is inside one. */
export function wordAt(model: Model, run: Run, pos: number): { from: number; to: number } | null {
  const isWord = (u: { from: number; to: number } | null): u is { from: number; to: number } =>
    !!u && /[\p{L}\p{N}_'&]/u.test(model.source.slice(u.from, u.to));
  if (!isWord(prevUnit(model, run, pos)) || !isWord(nextUnit(model, run, pos))) return null;
  let from = pos;
  for (let u = prevUnit(model, run, from); isWord(u); u = prevUnit(model, run, from)) from = u.from;
  let to = pos;
  for (let u = nextUnit(model, run, to); isWord(u); u = nextUnit(model, run, to)) to = u.to;
  return { from, to };
}

/** What typed text must be wrapped in to honour the pending formats. */
export function pendingWrap(model: Model, pos: number, marks: readonly string[]): Wrap | undefined {
  const run = runAt(model, pos);
  // Nothing waiting can be put on part of a [[Name]].
  if (!marks.length || run?.inlines.some((e) => isBareWiki(e) && e.openTo < pos && pos < e.closeFrom)) return undefined;
  let before = "";
  let after = "";
  for (const tag of marks) {
    const mark = markOfTag(tag);
    if (!mark) continue;
    const outer = run ? enclosing(run, pos, mark) : undefined;
    if (run && outer) {
      const gap = around(model, run, outer, pos);
      before = gap.close + gap.open.slice(openWithoutId(model, outer).length) + before;
      after = after + gap.close.slice(0, gap.close.length - `</${outer.tag}>`.length) + gap.open;
    } else {
      before += `<${mark.tag}>`;
      after = `</${mark.tag}>` + after;
    }
  }
  return { before, after };
}
