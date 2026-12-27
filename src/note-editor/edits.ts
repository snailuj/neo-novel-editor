// Every change live mode makes to a note, as pure functions of the source.
// Each returns deletions and insertions that leave tags balanced by
// construction: a tag is only removed together with its partner.

import { closeTag, ensureClosed, escapeText, isBlankSource, lineBreak, openTag, openWithoutId, lineStart, removeClose, removeElem, removeOpen, rename } from './markup.ts';
import { chain } from './chain.ts';
import { isBare, isCell, type Elem, type Model, type Range, type Run } from './model.ts';
import { outdent, liftFromQuote, unlist } from './lists.ts';
import { applyChanges, Patch, type Change } from './patch.ts';
import { isBareWiki } from './wiki.ts';
import { isBlank, nextUnit, openAt, outsideLink, overStart, prevUnit, runAfter, runAt, runBefore, snap } from './units.ts';

export interface Edit {
  changes: Change[];
  /** The cursor, in the changed source. */
  cursor: number;
}

const done = (patch: Patch, cursor: number): Edit => ({ changes: patch.changes(), cursor });
const at = (patch: Patch, pos: number, offset = 0): Edit => done(patch, patch.map(pos, -1) + offset);
const stay = (model: Model, cursor: number): Edit => ({ changes: [], cursor });

const isHeading = (elem: Elem): boolean => /^h[1-6]$/.test(elem.tag);
const isList = (elem: Elem): boolean => elem.tag === "ul" || elem.tag === "ol";

/** Deletes a range but keeps every tag whose partner lies outside it. */
export function cut(model: Model, patch: Patch, from: number, to: number): void {
  const kept: { from: number; to: number }[] = [];
  for (const e of model.elements) {
    if (e.to <= from || e.from >= to || (e.from >= from && e.to <= to)) continue;
    for (const tag of [{ from: e.from, to: e.openTo }, { from: e.closeFrom, to: e.to }]) {
      if (tag.to > from && tag.from < to && tag.to > tag.from) kept.push(tag);
    }
  }
  kept.sort((a, b) => a.from - b.from);
  let start = from;
  for (const tag of kept) {
    dropBetween(model, patch, start, tag.from, start > from);
    start = Math.max(start, tag.to);
  }
  patch.delete(start, to);
}

/** Between two surviving tags of different blocks, one line break survives too. */
function dropBetween(model: Model, patch: Patch, from: number, to: number, afterTag: boolean): void {
  if (to <= from) return;
  const inRun = model.runs.some((r) => r.from <= from && to <= r.to);
  const lead = afterTag && !inRun ? /^\r?\n[ \t]*/.exec(model.source.slice(from, to)) : null;
  patch.delete(from + (lead ? lead[0].length : 0), to);
}

function emptied(patch: Patch, elem: Elem): boolean {
  const { openTo, closeFrom } = elem;
  if (!patch.touches(openTo, closeFrom) || patch.insertsWithin(openTo, closeFrom)) return false;
  const left = patch.remaining(openTo, closeFrom);
  // Space inside an inline element is visible; space between blocks is layout.
  return elem.role === "inline" ? left === "" : isBlankSource(left);
}

/**
 * Removes elements an edit has left with nothing in them, children first, so a
 * list goes when its last item does. The block holding the cursor stays.
 */
export function tidy(model: Model, patch: Patch, cursor: number, inserting: boolean, apart = inserting): void {
  for (let i = model.elements.length - 1; i >= 0; i--) {
    const e = model.elements[i]!;
    if (e.role === "atom" || e.role === "block" || e.isVoid) continue;
    const holdsCursor = e.openTo <= cursor && cursor <= e.closeFrom;
    // A list with no items goes even from under the cursor; it has no line to stand on.
    if (holdsCursor && (inserting || e.role !== "inline") && e.tag !== "ul" && e.tag !== "ol") continue;
    // Already going whole: removing it again would take a neighbour's line break.
    if (patch.remaining(e.from, e.to) === "" || !emptied(patch, e)) continue;
    if (e.role === "inline") patch.delete(e.from, e.to);
    else {
      removeElem(patch, e);
      dropStrandedLayout(patch, e);
      mergeAround(model, patch, e, apart);
    }
  }
}

/** Takes the line breaks left between the last surviving markup and a removed block. */
function dropStrandedLayout(patch: Patch, elem: Elem): void {
  const cuts = patch.deleted();
  let at = elem.from;
  for (;;) {
    const cut = cuts.find((c) => c.from < at && at <= c.to);
    if (cut) at = cut.from;
    else if (at > 0 && /\s/.test(patch.source[at - 1]!)) at--;
    else break;
  }
  patch.delete(at, elem.from);
}

/** Two lists parted only by a block that is going become one list again, unless they are to stay `apart`. */
function mergeAround(model: Model, patch: Patch, gone: Elem, apart = false): void {
  if (apart) return;
  const siblings = gone.parent!.children;
  const i = siblings.indexOf(gone);
  const before = siblings[i - 1];
  const after = siblings[i + 1];
  if (!before || !after || before.tag !== after.tag || !["ul", "ol"].includes(before.tag)) return;
  const between = model.source.slice(before.to, gone.from) + model.source.slice(gone.to, after.from);
  // Both lists must be staying, or the tags dropped here belong to nothing.
  const stays = (list: Elem) => !isBlankSource(patch.remaining(list.openTo, list.closeFrom)) && !patch.touches(list.from, list.openTo) && !patch.touches(list.closeFrom, list.to);
  if (!isBlankSource(between) || !before.closed || !stays(before) || !stays(after)) return;
  removeClose(patch, before);
  removeOpen(patch, after);
}

/** Moves what is left of the last run up to the end of the first. */
function join(model: Model, patch: Patch, from: number, to: number, first: Run, last: Run): void {
  cut(model, patch, from, first.to);
  cut(model, patch, first.to, last.from);
  let open = openAt(last, to).filter((e) => e.from < to);
  const before = first.inlines.find((e) => e.role === "inline" && e.to === first.to && e.from < from && e.closeFrom >= from);
  let tailAt = first.to;
  // Two neighbouring <em>s with the same open tag are one <em>.
  // Two [[Name]]s open alike and are still two links.
  if (before && !isBareWiki(before) && open[0] && openTag(model, before) === openTag(model, open[0])) {
    patch.delete(before.closeFrom, before.to);
    open = open.slice(1);
    // Inside that element, so it is not taken for empty and removed.
    tailAt = before.closeFrom;
  }
  patch.delete(last.from, last.to);
  patch.insert(tailAt, open.map((e) => openTag(model, e)).join("") + model.source.slice(to, last.to));
}

interface Span {
  from: number;
  to: number;
  first: Run | null;
  last: Run | null;
  cursor: number;
}

function spanOf(model: Model, a: number, b: number): Span {
  const from = snap(model, Math.min(a, b), -1);
  const to = a === b ? from : snap(model, Math.max(a, b), 1);
  const first = runAt(model, from);
  const last = model.runs.findLast((r) => r.from <= to && to <= r.to) ?? null;
  // The cursor belongs to whichever end is in a run, so that block survives.
  return { from, to, first, last, cursor: first ? from : last ? to : from };
}

function removeSpan(model: Model, patch: Patch, span: Span, inserting: boolean, apart = inserting): void {
  const { from, to, first, last } = span;
  if (from === to) return;
  if (first && last && first !== last) join(model, patch, from, to, first, last);
  else cut(model, patch, from, to);
  tidy(model, patch, span.cursor, inserting, apart);
}

/** The cursor must end up where it can be seen. */
function settle(model: Model, patch: Patch, span: Span): Edit {
  if (span.first || span.last || isCell(model)) return at(patch, span.cursor);
  const { body } = model;
  if (isBlankSource(patch.remaining(body.from, body.to))) {
    patch.insert(span.from, "<p></p>");
    return at(patch, span.from, 3);
  }
  // The nearest text on either side, so long as no surviving rule or table is in the way.
  const apart = (from: number, to: number) => model.blocks.some((b) => b.from >= from && b.to <= to && patch.remaining(b.from, b.to) !== "");
  const before = model.runs.findLast((r) => r.to <= span.from);
  if (before && !apart(before.to, span.from)) return at(patch, before.to);
  const after = runAfter(model, span.to);
  return at(patch, after && !apart(span.to, after.from) ? after.from : span.from);
}

/** A range in the body less the line breaks at an end outside the text, so that the blocks beside it keep lines of their own. */
export function withoutBreaks(model: Model, a: number, b: number): Range {
  const start = Math.max(a, model.body.from);
  const picked = model.source.slice(start, b);
  const from = runAt(model, start) ? start : start + (/^\s*\n[ \t]*/.exec(picked)?.[0].length ?? 0);
  const to = runAt(model, b) ? b : b - (/\r?\n\s*$/.exec(picked)?.[0].length ?? 0);
  return { from, to: Math.max(from, to) };
}

/**
 * A selection with neither end in text leaves no line to go on with, so a new
 * one takes its place, holding `before` and `after` with the cursor between.
 * Null for any other selection, for none, and in a cell, which holds no line of its own.
 */
export function newLineOver(model: Model, a: number, b: number, before = "", after = "", exactly = false): Edit | null {
  const whole = spanOf(model, a, b);
  if (whole.from === whole.to || whole.first || whole.last || isCell(model)) return null;
  const inner = withoutBreaks(model, whole.from, whole.to);
  // A block with its text on lines of its own holds the line already.
  if (runAt(model, inner.from)?.block.role === "text") return insertMarkup(model, inner.from, inner.to, before, { before: "", after }, exactly);
  const span = { ...whole, ...inner, cursor: inner.from };
  let box = containerAt(model, span.from);
  let where = span.from;
  // A list with every item selected is going, so the line stands where it was.
  while (isList(box) && box.children.every((item) => item.from >= span.from && item.to <= span.to)) {
    where = box.from;
    box = box.parent!;
  }
  const lead = where < span.from ? model.source.slice(lineStart(model.source, where), where) : "";
  const open = lead + (isList(box) ? "<li>" : "<p>") + before;
  const patch = new Patch(model.source);
  // Ahead of the removal, which then keeps the list or quote the line is in.
  // A selection of a line break alone is split in two by the line.
  patch.insert(where, open + after + (isList(box) ? "</li>" : "</p>") + (span.from === span.to ? "\n" : ""));
  removeSpan(model, patch, span, true);
  return at(patch, where, open.length);
}

/** `apart` for a selection something else is to replace: the lists beside it stay two lists. */
export function deleteRange(model: Model, a: number, b: number, apart = false): Edit {
  const span = spanOf(model, a, b);
  if (span.from === span.to) return stay(model, span.from);
  const patch = new Patch(model.source);
  removeSpan(model, patch, span, false, apart);
  return settle(model, patch, span);
}

/**
 * Where content aimed at `pos` should really go. A position between blocks has
 * no line on screen, so it means the end of the text before it, or the start of
 * the text after it, unless a rule or table stands in between.
 */
export function landing(model: Model, pos: number): number {
  if (runAt(model, pos)) return pos;
  const before = runBefore(model, pos);
  const after = runAfter(model, pos);
  const apart = (from: number, to: number) => model.blocks.some((b) => b.from >= from && b.to <= to);
  if (before && !apart(before.to, pos)) return before.to;
  if (after && !apart(pos, after.from)) return after.from;
  return pos;
}

/** The nearest element whose content holds `pos`. */
export function containerAt(model: Model, pos: number): Elem {
  return model.elements.findLast((e) => e.openTo <= pos && pos <= e.closeFrom && !e.isVoid && e.role !== "atom") ?? model.root;
}

export interface Wrap {
  before: string;
  after: string;
}

/** A span to put something over, whose ends at a link's edges are outside the link. */
function offLinks(model: Model, { from, to }: Span): Span {
  const start = overStart(model, from, to);
  const span = spanOf(model, start, Math.max(start, to));
  return span.first ? span : { ...span, cursor: outsideLink(model, span.cursor) };
}

/**
 * Puts ready-made inline markup where the selection is. The edge of a link means just
 * outside it, for a cursor and for either end of a selection, unless it goes `exactly` there.
 */
export function insertMarkup(model: Model, a: number, b: number, html: string, wrap: Wrap = { before: "", after: "" }, exactly = false): Edit {
  const fresh = newLineOver(model, a, b, wrap.before + html, wrap.after, exactly);
  if (fresh) return fresh;
  let span = spanOf(model, a, b);
  if (span.from !== span.to && !exactly) span = offLinks(model, span);
  if (span.from === span.to) {
    const place = landing(model, span.from);
    const to = exactly ? place : outsideLink(model, place);
    span = spanOf(model, to, to);
  } else if (!span.first && !span.last) {
    // Nothing at either end survives to type into, so find a place afterwards.
    const cleared = deleteRange(model, span.from, span.to);
    const next = model.read(applyChanges(model.source, cleared.changes));
    return chain(model, cleared, insertMarkup(next, cleared.cursor, cleared.cursor, html, wrap, exactly));
  }
  const patch = new Patch(model.source);
  const where = span.cursor;
  const run = runAt(model, where);
  const bare = !run || (run.block.role === "root" && run.from === run.to);
  const item = isList(containerAt(model, where)) ? "li" : "p";
  const before = (bare ? `<${item}>` : "") + wrap.before;
  const after = wrap.after + (bare ? `</${item}>` : "");
  // Typed text goes in ahead of anything a join brings up to the same place.
  patch.insert(where, before + html + after);
  removeSpan(model, patch, span, html !== "");
  return at(patch, where, before.length + html.length);
}

export function insertText(model: Model, a: number, b: number, text: string, wrap?: Wrap, exactly = false): Edit {
  return text ? insertMarkup(model, a, b, escapeText(text), wrap, exactly) : deleteRange(model, a, b);
}

/** Moves a split point out of the edges of inline elements, so no half is empty. */
export function splitPoint(model: Model, run: Run, pos: number): number {
  // Cut in two, [[Name]] would name two other notes.
  let out = run.inlines.find((e) => isBareWiki(e) && e.openTo < pos && pos < e.closeFrom)?.to ?? pos;
  for (let e; (e = run.inlines.find((x) => x.role === "inline" && x.closeFrom === out && x.to > out)); ) out = e.to;
  if (out !== pos) return out;
  for (let e; (e = run.inlines.find((x) => x.role === "inline" && x.openTo === out)); ) out = e.from;
  return out;
}

/** True when a run is the last thing its block holds. */
const endsBlock = (model: Model, run: Run): boolean => isBlankSource(model.source.slice(run.to, run.block.closeFrom));
const startsBlock = (model: Model, run: Run): boolean =>
  run.task !== null || isBlankSource(model.source.slice(run.block.openTo, run.from));

const CHECKBOX = '<input type="checkbox"> ';

/** The open tag, close tag and marker of the block that follows `run`'s block. */
function sibling(model: Model, run: Run, atEnd: boolean): { open: string; close: string } {
  const b = run.block;
  if (atEnd && (isHeading(b) || b.tag === "figcaption")) return { open: "<p>", close: "</p>" };
  return { open: openWithoutId(model, b) + (run.task ? CHECKBOX : ""), close: `</${b.tag}>` };
}

/** Enter on a block with nothing in it leaves whatever the block is inside. */
function leaveEmpty(model: Model, run: Run): Edit | null {
  const b = run.block;
  const patch = new Patch(model.source);
  if (b.tag === "li") {
    if (b.parent?.parent?.tag === "li") outdent(model, patch, b);
    else unlist(model, patch, [b], "p");
  } else if (b.tag === "p" && b.parent?.tag === "blockquote") liftFromQuote(model, patch, b);
  else if (b.tag === "blockquote" || isHeading(b)) rename(patch, b, "p");
  else return null;
  return at(patch, run.from);
}

/** Text written straight into the body gets a paragraph before it is split. */
function splitBare(model: Model, run: Run, pos: number): Edit {
  const patch = new Patch(model.source);
  const tag = run.block.tag === "ul" || run.block.tag === "ol" ? "li" : "p";
  patch.insert(run.from, `<${tag}>`);
  patch.insert(run.to, `</${tag}>`);
  const wrapped: Edit = { changes: patch.changes(), cursor: patch.map(pos, pos === run.from ? 1 : -1) };
  const next = model.read(applyChanges(model.source, wrapped.changes));
  return chain(model, wrapped, splitBlock(next, wrapped.cursor));
}

export function softBreak(model: Model, pos: number): Edit {
  const where = snap(model, pos, -1);
  const run = runAt(model, where);
  if (!run) return insertMarkup(model, where, where, "<br>");
  return insertMarkup(model, where, where, run.pre ? "\n" : "<br>");
}

export function splitBlock(model: Model, pos: number): Edit {
  const where = snap(model, pos, -1);
  const run = runAt(model, where) ?? runBefore(model, where) ?? runAfter(model, where);
  if (!run) return insertMarkup(model, where, where, "");
  if (run.pre) return insertMarkup(model, where, where, "\n");
  const inRun = Math.max(run.from, Math.min(run.to, where));
  if (isBlank(model, run) && endsBlock(model, run) && startsBlock(model, run)) {
    const left = leaveEmpty(model, run);
    if (left) return left;
  }
  if (run.block.tag === "figcaption" || isCell(model)) return softBreak(model, inRun);
  if (isBare(run.block)) return splitBare(model, run, inRun);
  return splitAt(model, run, inRun);
}

function splitAt(model: Model, run: Run, pos: number): Edit {
  const b = run.block;
  const patch = new Patch(model.source);
  const nl = lineBreak(model, b);
  const atStart = !prevUnit(model, run, pos);
  const atEnd = !nextUnit(model, run, pos);
  ensureClosed(patch, b);
  if (atStart && !atEnd && startsBlock(model, run)) {
    const above = isHeading(b) ? { open: "<p>", close: "</p>" } : sibling(model, run, false);
    patch.insert(b.from, above.open + above.close + nl);
    return at(patch, pos);
  }
  const next = sibling(model, run, atEnd);
  if (atEnd && endsBlock(model, run)) {
    const lead = nl + next.open;
    patch.insert(b.to, lead + next.close);
    return at(patch, b.to, lead.length);
  }
  const split = splitPoint(model, run, pos);
  const open = openAt(run, split);
  const closers = open.map(closeTag).reverse().join("");
  const openers = open.map((e) => openWithoutId(model, e)).join("");
  const insert = `${closers}</${b.tag}>${nl}${next.open}${openers}`;
  patch.insert(split, insert);
  return at(patch, split, insert.length);
}

/** Deletes one visible thing, and the inline element it leaves empty. */
function deleteUnit(model: Model, unit: { from: number; to: number }): Edit {
  const patch = new Patch(model.source);
  cut(model, patch, unit.from, unit.to);
  tidy(model, patch, unit.from, false);
  return at(patch, unit.from);
}

function removeBlock(model: Model, block: Elem, landing: number): Edit {
  const patch = new Patch(model.source);
  removeElem(patch, block);
  mergeAround(model, patch, block);
  tidy(model, patch, landing, false);
  return at(patch, landing);
}

function removeAtom(model: Model, atom: Elem, cursor: number): Edit {
  const patch = new Patch(model.source);
  removeElem(patch, atom);
  tidy(model, patch, cursor, false);
  return at(patch, cursor);
}

/** Backspace with nothing before the cursor first turns the block into a paragraph. */
function demote(model: Model, run: Run): Edit | null {
  const b = run.block;
  if (!startsBlock(model, run)) return null;
  const patch = new Patch(model.source);
  if (isHeading(b) || b.tag === "blockquote") rename(patch, b, "p");
  else if (b.tag === "li") {
    if (b.parent?.parent?.tag === "li") outdent(model, patch, b);
    else unlist(model, patch, [b], "p");
  } else if (b.tag === "p" && b.parent?.tag === "blockquote" && b.parent.children[0] === b) liftFromQuote(model, patch, b);
  else return null;
  return at(patch, run.from);
}

const isSpare = (model: Model, run: Run): boolean => run.block.tag === "p" && isBlank(model, run);

/** Takes out the empty paragraph the cursor leaves for another place in the note. */
export const dropSpare = (model: Model, run: Run, landing: number): Edit | null =>
  isSpare(model, run) ? removeBlock(model, run.block, landing) : null;

function joinBack(model: Model, run: Run): Edit {
  const prev = runBefore(model, run.from - 1);
  const next = runAfter(model, run.to + 1);
  if (isSpare(model, run)) {
    const landing = prev ? prev.to : next?.from;
    if (landing !== undefined) return removeBlock(model, run.block, landing);
  }
  const atom = model.blocks.findLast((e) => e.to <= run.from && e.from >= (prev?.to ?? model.body.from));
  if (atom) return removeAtom(model, atom, run.from);
  if (!prev) return stay(model, run.from);
  // Joining into pre would turn the paragraph's line breaks into real ones.
  if (run.pre) return stay(model, prev.to);
  return deleteRange(model, prev.to, run.from);
}

export function backspace(model: Model, pos: number): Edit {
  const where = snap(model, pos, -1);
  const run = runAt(model, where);
  if (!run) return stay(model, runBefore(model, where)?.to ?? runAfter(model, where)?.from ?? where);
  const unit = prevUnit(model, run, where);
  if (unit) return deleteUnit(model, unit);
  return demote(model, run) ?? joinBack(model, run);
}

/** Deletes back or forward to the edge of a word, within one block. */
export function deleteWord(model: Model, pos: number, dir: -1 | 1): Edit {
  const where = snap(model, pos, dir);
  const run = runAt(model, where);
  const step = dir < 0 ? prevUnit : nextUnit;
  let edge = where;
  let inWord = false;
  for (let unit = run && step(model, run, edge); unit; unit = step(model, run!, edge)) {
    const word = /[\p{L}\p{N}_'&]/u.test(model.source.slice(unit.from, unit.to));
    if (inWord && !word) break;
    inWord ||= word;
    edge = dir < 0 ? unit.from : unit.to;
  }
  if (edge === where) return dir < 0 ? backspace(model, where) : deleteForward(model, where);
  return deleteRange(model, where, edge);
}

export function deleteForward(model: Model, pos: number): Edit {
  const where = snap(model, pos, 1);
  const run = runAt(model, where);
  if (!run) return stay(model, runAfter(model, where)?.from ?? where);
  const unit = nextUnit(model, run, where);
  if (unit) return deleteUnit(model, unit);
  const next = runAfter(model, run.to + 1);
  if (isSpare(model, run) && next) return removeBlock(model, run.block, next.from);
  const atom = model.blocks.find((e) => e.from >= run.to && e.to <= (next?.from ?? model.body.to));
  if (atom) return removeAtom(model, atom, where);
  if (!next || next.pre !== run.pre) return stay(model, where);
  return deleteRange(model, run.to, next.from);
}
