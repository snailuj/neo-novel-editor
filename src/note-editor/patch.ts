// An edit collected as deletions and insertions against one source. Callers
// never have to reason about offsets moving under them; they are all original.

import type { Range } from './model.ts';

export interface Change {
  from: number;
  to: number;
  insert: string;
}

export function applyChanges(source: string, changes: readonly Change[]): string {
  let out = "";
  let done = 0;
  for (const c of changes) {
    out += source.slice(done, c.from) + c.insert;
    done = c.to;
  }
  return out + source.slice(done);
}

/** The one span where two texts differ. */
export function difference(was: string, now: string): Change | null {
  if (was === now) return null;
  const most = Math.min(was.length, now.length);
  let from = 0;
  while (from < most && was[from] === now[from]) from++;
  let tail = 0;
  while (tail < most - from && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
  return { from, to: was.length - tail, insert: now.slice(from, now.length - tail) };
}

export class Patch {
  private readonly cuts: Range[] = [];
  private readonly adds: { at: number; text: string }[] = [];

  readonly source: string;

  constructor(source: string) {
    this.source = source;
  }

  delete(from: number, to: number): void {
    if (to > from) this.cuts.push({ from, to });
  }

  /** Text goes before the original character at `at`; same-place inserts keep call order. */
  insert(at: number, text: string): void {
    if (text) this.adds.push({ at, text });
  }

  /** The deletions as sorted, disjoint ranges. */
  deleted(): Range[] {
    const out: Range[] = [];
    for (const cut of [...this.cuts].sort((a, b) => a.from - b.from || a.to - b.to)) {
      const last = out.at(-1);
      if (last && cut.from <= last.to) last.to = Math.max(last.to, cut.to);
      else out.push({ ...cut });
    }
    return out;
  }

  /** What would be left of a source range, ignoring insertions. */
  remaining(from: number, to: number): string {
    let out = "";
    let at = from;
    for (const cut of this.deleted()) {
      if (cut.to <= at || cut.from >= to) continue;
      out += this.source.slice(at, Math.max(at, cut.from));
      at = cut.to;
    }
    return out + this.source.slice(at, Math.max(at, to));
  }

  touches(from: number, to: number): boolean {
    return this.cuts.some((c) => c.from < to && c.to > from);
  }

  insertsWithin(from: number, to: number): boolean {
    return this.adds.some((a) => a.at >= from && a.at <= to);
  }

  changes(): Change[] {
    const cuts = this.deleted();
    const at = new Map<number, Change>();
    for (const cut of cuts) at.set(cut.from, { from: cut.from, to: cut.to, insert: "" });
    for (const add of this.adds) {
      // Text aimed inside a deletion lands where the deletion starts.
      const pos = cuts.find((c) => c.from < add.at && add.at < c.to)?.from ?? add.at;
      const change = at.get(pos) ?? { from: pos, to: pos, insert: "" };
      change.insert += add.text;
      at.set(pos, change);
    }
    return [...at.values()].sort((a, b) => a.from - b.from || a.to - b.to);
  }

  /** Where an original position ends up. assoc > 0 puts it after text inserted there. */
  map(pos: number, assoc: -1 | 1 = -1): number {
    let shift = 0;
    for (const c of this.changes()) {
      if (c.from > pos || (c.from === pos && assoc < 0)) break;
      if (c.to > pos) return c.from + shift + (assoc > 0 ? c.insert.length : 0);
      shift += c.insert.length - (c.to - c.from);
    }
    return pos + shift;
  }
}
