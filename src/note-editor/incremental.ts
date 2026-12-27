// Plain typing inside one run cannot change the note's structure, and nor can an edit that
// keeps to one table cell, so the model is moved along instead of read again: reading 100 KB
// takes longer than a keystroke may. Anything else returns null and the note is read whole.

import { cellStarting, keepsToCell } from './grid.ts';
import { commentsIn, type Elem, type Model, type Range, type Run } from './model.ts';
import { snap } from './units.ts';
import { typedLinksHold } from './wiki.ts';

/** Characters that can never start markup or change a line. */
const PLAIN = /^[^<\r\n]*$/;
/** A run edge next to a line break would be trimmed differently by a full read. */
const UNTRIMMED = /^[ \t\f]*[\r\n]|[\r\n][ \t\f]*$/;

/** Tags of a table the parser took apart, which a letter more or less can put together again. */
const TABLE_TAG = /<\/?(?:table|caption|colgroup|col|thead|tbody|tfoot|tr|td|th)\b/i;

function eligible(model: Model, run: Run, from: number, to: number, text: string): boolean {
  if (run.from === run.to || run.to - run.from + text.length - (to - from) <= 0) return false;
  if (TABLE_TAG.test(model.source.slice(run.from, run.to))) return false;
  if (!PLAIN.test(text) || !PLAIN.test(model.source.slice(from, to))) return false;
  // A "<" that stood alone starts a tag with a letter behind it.
  if (model.source[from - 1] === "<") return false;
  if (snap(model, from, -1) !== from || snap(model, to, 1) !== to) return false;
  if (from === run.from && model.source[from - 1] !== ">") return false;
  return to !== run.to || model.source[to] === "<";
}

/** The same elements with everything behind the change moved by `delta`. */
function moved(model: Model, block: Elem, inlines: readonly Elem[], from: number, to: number, delta: number): Map<Elem, Elem> {
  const holds = new Set<Elem>(inlines);
  for (let e: Elem | null = block; e; e = e.parent) holds.add(e);
  const out = new Map<Elem, Elem>();
  for (const e of [model.root, ...model.elements]) {
    const copy: Elem = { ...e, parent: e.parent && out.get(e.parent)!, children: [] };
    if (e.from >= to && e !== model.root) {
      copy.from += delta;
      copy.openTo += delta;
      copy.closeFrom += delta;
      copy.to += delta;
      copy.attrRanges = Object.fromEntries(Object.entries(e.attrRanges).map(([k, r]) => [k, { from: r.from + delta, to: r.to + delta }]));
    } else if (e.to > from || e === model.root || (!e.closed && holds.has(e) && e.to === from)) {
      // Around the change: only what lies behind it moves.
      if (e.closeFrom >= to) copy.closeFrom += delta;
      copy.to += delta;
    }
    copy.parent?.children.push(copy);
    out.set(e, copy);
  }
  return out;
}

/** The model with the text of [from, to) changed, and everything behind it moved by `delta`. */
function carried(model: Model, source: string, elems: Map<Elem, Elem>, to: number, delta: number, run?: Run): Model {
  const shift = (r: Range): Range => (r.from >= to ? { from: r.from + delta, to: r.to + delta } : r);
  let edited: Run | undefined;
  const runs = model.runs.map((r) => {
    const range = r === run ? { from: r.from, to: r.to + delta } : shift(r);
    const next: Run = {
      from: range.from,
      to: range.to,
      pre: r.pre,
      block: elems.get(r.block)!,
      task: r.task && elems.get(r.task)!,
      inlines: r.inlines.map((e) => elems.get(e)!),
    };
    if (r === run) edited = next;
    return next;
  });
  const { edited: _run, editedTable: _table, ...rest } = model;
  return {
    ...rest,
    source,
    body: { from: model.body.from, to: model.body.to + delta },
    root: elems.get(model.root)!,
    elements: model.elements.map((e) => elems.get(e)!),
    blocks: model.blocks.map((e) => elems.get(e)!),
    comments: model.comments.map(shift),
    runs,
    ...(edited && { edited }),
  };
}

/** The model after replacing [from, to) with `text`, if that is plain typing. */
export function typedInPlace(model: Model, source: string, from: number, to: number, text: string): Model | null {
  const run = model.runs.find((r) => r.from <= from && to <= r.to);
  if (!run || !eligible(model, run, from, to, text)) return null;
  const delta = text.length - (to - from);
  if (UNTRIMMED.test(source.slice(run.from, run.to + delta)) && !run.pre) return null;
  const next = carried(model, source, moved(model, run.block, run.inlines, from, to, delta), to, delta, run);
  // A sign put beside or between brackets can make, unmake or rename a link some way off.
  return typedLinksHold(next, next.edited!) ? next : null;
}

/** The model after an edit made through the cell whose content starts at `start`, if it kept to that cell. */
export function typedInCell(model: Model, source: string, changes: readonly Range[], start: number): Model | null {
  const at = cellStarting(model, start);
  if (!at || !keepsToCell(model.source, source, changes, at)) return null;
  const [to, delta] = [at.table.from + at.cell.to, source.length - model.source.length];
  const elems = moved(model, at.table, [], start, to, delta);
  const editedTable = elems.get(at.table)!;
  const next = carried(model, source, elems, to, delta);
  const around = next.comments.filter((c) => c.to <= editedTable.from || c.from >= editedTable.to);
  const comments = [...around, ...commentsIn(source, editedTable)].sort((a, b) => a.from - b.from);
  return { ...next, comments, editedTable };
}
