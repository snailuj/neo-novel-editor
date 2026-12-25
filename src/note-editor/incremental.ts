// Plain typing inside one run cannot change the note's structure, so the model
// is moved along instead of read again: reading 100 KB takes longer than a
// keystroke may. Anything less plain returns null and the note is read whole.

import type { Elem, Model, Range, Run } from './model.ts';
import { snap } from './units.ts';
import { isBareWiki, WIKI } from './wiki.ts';

/** Characters that can never start markup or change a line. */
const PLAIN = /^[^<\r\n]*$/;
/** A run edge next to a line break would be trimmed differently by a full read. */
const UNTRIMMED = /^[ \t\f]*[\r\n]|[\r\n][ \t\f]*$/;

/** True when the change can neither make, unmake nor rename a typed link. */
function keepsTyped(model: Model, run: Run, from: number, to: number, text: string): boolean {
  const links = run.inlines.filter((e) => e.tag === WIKI);
  const now = model.source.slice(run.from, from) + text + model.source.slice(to, run.to);
  if (now.split(WIKI).length - 1 !== links.length) return false;
  if (!links.length) return true;
  if (/[!`[\]|]/.test(text + model.source.slice(from, to))) return false;
  return !links.some((e) => isBareWiki(e) && from <= e.closeFrom && to >= e.openTo);
}

function eligible(model: Model, run: Run, from: number, to: number, text: string): boolean {
  if (run.from === run.to || run.to - run.from + text.length - (to - from) <= 0) return false;
  if (!PLAIN.test(text) || !PLAIN.test(model.source.slice(from, to)) || !keepsTyped(model, run, from, to, text)) return false;
  if (snap(model, from, -1) !== from || snap(model, to, 1) !== to) return false;
  if (from === run.from && model.source[from - 1] !== ">") return false;
  return to !== run.to || model.source[to] === "<";
}

/** The same elements with everything behind the change moved by `delta`. */
function moved(model: Model, run: Run, from: number, to: number, delta: number): Map<Elem, Elem> {
  const holds = new Set<Elem>(run.inlines);
  for (let e: Elem | null = run.block; e; e = e.parent) holds.add(e);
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

/** The model after replacing [from, to) with `text`, if that is plain typing. */
export function typedInPlace(model: Model, source: string, from: number, to: number, text: string): Model | null {
  const run = model.runs.find((r) => r.from <= from && to <= r.to);
  if (!run || !eligible(model, run, from, to, text)) return null;
  const delta = text.length - (to - from);
  if (UNTRIMMED.test(source.slice(run.from, run.to + delta)) && !run.pre) return null;
  const elems = moved(model, run, from, to, delta);
  const shift = (r: Range): Range => (r.from >= to ? { from: r.from + delta, to: r.to + delta } : r);
  let edited = run;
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
  return {
    ...model,
    source,
    body: { from: model.body.from, to: model.body.to + delta },
    root: elems.get(model.root)!,
    elements: model.elements.map((e) => elems.get(e)!),
    blocks: model.blocks.map((e) => elems.get(e)!),
    comments: model.comments.map(shift),
    runs,
    edited,
  };
}
