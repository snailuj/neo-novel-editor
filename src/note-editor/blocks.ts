// Toolbar commands that change what a block is.

import { ensureClosed, lineBreak, removeClose, removeOpen, rename } from './markup.ts';
import { isBare, type Elem, type Model, type Run } from './model.ts';
import { liftFromQuote, removeCheckbox, unlist } from './lists.ts';
import type { Patch } from './patch.ts';
import { isBlank, runAt, runBefore } from './units.ts';

export type BlockName = "paragraph" | "heading1" | "heading2" | "heading3" | "bulletList" | "numberedList" | "taskList" | "quote";

const TAGS: Record<string, string> = { paragraph: "p", heading1: "h1", heading2: "h2", heading3: "h3" };

const quoteOf = (elem: Elem): Elem | null => {
  for (let e: Elem | null = elem; e; e = e.parent) if (e.tag === "blockquote") return e;
  return null;
};

export const listKind = (run: Run): BlockName | null => {
  const li = run.block;
  if (li.tag !== "li") return null;
  if (run.task) return "taskList";
  return li.parent?.tag === "ol" ? "numberedList" : "bulletList";
};

/** The first run of each block the selection touches, leaving code and captions alone. */
export function pickedRuns(model: Model, from: number, to: number): Run[] {
  const touched = from === to ? [runAt(model, from) ?? runBefore(model, from)] : model.runs.filter((r) => r.to >= from && r.from <= to);
  const seen = new Set<Elem>();
  const out: Run[] = [];
  for (const run of touched) {
    if (!run || run.pre || run.block.tag === "figcaption" || seen.has(run.block)) continue;
    // Each stretch of loose text is a block of its own; a real block is named by its first run.
    if (isBare(run.block)) out.push(run);
    else {
      seen.add(run.block);
      out.push(model.runs.find((r) => r.block === run.block) ?? run);
    }
  }
  return out;
}

export function blockNames(run: Run): BlockName[] {
  const out: BlockName[] = [];
  const list = listKind(run);
  if (quoteOf(run.block)) out.push("quote");
  if (list) return [...out, list];
  const heading = /^h([1-3])$/.exec(run.block.tag);
  if (heading) out.push(`heading${heading[1]}` as BlockName);
  else if (run.block.tag === "p" || isBare(run.block)) out.push("paragraph");
  return out;
}

/** Gives bare body text a block of its own. */
function wrapRun(patch: Patch, run: Run, open: string, close: string): void {
  patch.insert(run.from, open);
  patch.insert(run.to, close);
}

function toPlain(model: Model, patch: Patch, runs: Run[], tag: string): void {
  const lists = new Map<Elem, Elem[]>();
  for (const run of runs) {
    const block = run.block;
    if (block.tag === "li") {
      // A nested item cannot hold a heading; it has to be moved out first.
      if (block.parent?.parent?.tag !== "li") lists.set(block.parent!, [...(lists.get(block.parent!) ?? []), block]);
    } else if (isBare(block)) wrapRun(patch, run, `<${tag}>`, `</${tag}>`);
    else if (block.tag !== tag) rename(patch, block, tag);
  }
  for (const items of lists.values()) unlist(model, patch, items, tag);
}

/** Groups blocks that sit next to each other, so they can share one wrapper. */
function neighbours(elems: Elem[]): Elem[][] {
  const groups: Elem[][] = [];
  for (const elem of elems) {
    const group = groups.at(-1);
    const last = group?.at(-1);
    const siblings = elem.parent?.children ?? [];
    if (group && last && last.parent === elem.parent && siblings.indexOf(last) + 1 === siblings.indexOf(elem)) group.push(elem);
    else groups.push([elem]);
  }
  return groups;
}

const CHECKBOX = '<input type="checkbox"> ';

function retypeList(model: Model, patch: Patch, runs: Run[], target: BlockName, seen: Set<Elem>): void {
  for (const run of runs) {
    const li = run.block;
    const list = li.parent!;
    const tag = target === "numberedList" ? "ol" : "ul";
    if (list.tag !== tag && !seen.has(list)) rename(patch, list, tag);
    seen.add(list);
    if (target === "taskList" && !run.task) patch.insert(li.openTo, CHECKBOX);
    if (target !== "taskList") removeCheckbox(patch, li);
  }
}

function newList(model: Model, patch: Patch, group: Elem[], target: BlockName): void {
  const tag = target === "numberedList" ? "ol" : "ul";
  const first = group[0]!;
  const last = group.at(-1)!;
  const siblings = first.parent!.children;
  const before = siblings[siblings.indexOf(first) - 1];
  const after = siblings[siblings.indexOf(last) + 1];
  const joins = (e: Elem | undefined): e is Elem => !!e && e.tag === tag && e.closed;
  const nl = lineBreak(model, first);
  if (joins(before)) removeClose(patch, before);
  else patch.insert(first.from, `<${tag}>${nl}`);
  for (const elem of group) {
    rename(patch, elem, "li");
    if (target === "taskList") patch.insert(elem.openTo, CHECKBOX);
  }
  if (joins(after)) removeOpen(patch, after);
  else patch.insert(last.to, `${nl}</${tag}>`);
}

function toList(model: Model, patch: Patch, runs: Run[], target: BlockName): void {
  retypeList(model, patch, runs.filter((r) => r.block.tag === "li"), target, new Set());
  const rest = runs.filter((r) => r.block.tag !== "li");
  const tag = target === "numberedList" ? "ol" : "ul";
  for (const run of rest.filter((r) => isBare(r.block))) {
    const box = target === "taskList" ? CHECKBOX : "";
    wrapRun(patch, run, `<${tag}><li>${box}`, `</li></${tag}>`);
  }
  for (const group of neighbours(rest.filter((r) => !isBare(r.block)).map((r) => r.block))) newList(model, patch, group, target);
}

/** What a quote would wrap for a block: a list goes in whole. */
function quotable(elem: Elem): Elem {
  let out = elem;
  while (out.parent && (out.tag === "li" || out.tag === "ul" || out.tag === "ol")) {
    if (out.parent.role === "root" || out.parent.tag === "blockquote") break;
    out = out.parent;
  }
  return out;
}

function quote(model: Model, patch: Patch, runs: Run[]): void {
  const units: Elem[] = [];
  for (const run of runs) {
    if (quoteOf(run.block)) continue;
    if (isBare(run.block)) wrapRun(patch, run, "<blockquote><p>", "</p></blockquote>");
    else if (!units.includes(quotable(run.block))) units.push(quotable(run.block));
  }
  for (const group of neighbours(units)) {
    const nl = group.length > 1 || group[0]!.tag !== "p" ? lineBreak(model, group[0]!) : "";
    patch.insert(group[0]!.from, `<blockquote>${nl}`);
    patch.insert(group.at(-1)!.to, `${nl}</blockquote>`);
  }
}

function unquote(model: Model, patch: Patch, runs: Run[]): void {
  const done = new Set<Elem>();
  for (const run of runs) {
    const block = run.block;
    if (block.tag === "p" && block.parent?.tag === "blockquote" && runs.length === 1) {
      liftFromQuote(model, patch, block);
      continue;
    }
    const around = quoteOf(block);
    if (!around || done.has(around)) continue;
    done.add(around);
    if (block === around) rename(patch, around, "p");
    else {
      ensureClosed(patch, around);
      removeOpen(patch, around);
      removeClose(patch, around);
    }
  }
}

/** Applies a block command; asking for what every block already is turns it off. */
export function setBlock(model: Model, patch: Patch, from: number, to: number, target: BlockName): void {
  const runs = pickedRuns(model, from, to);
  if (!runs.length) return;
  for (const run of runs) if (!isBare(run.block)) ensureClosed(patch, run.block);
  const already = runs.every((run) => blockNames(run).includes(target));
  if (target === "quote") (already ? unquote : quote)(model, patch, runs);
  else if (TAGS[target]) toPlain(model, patch, runs, TAGS[target]!);
  else if (already) toPlain(model, patch, runs, "p");
  else toList(model, patch, runs, target);
}

/** The element a rule goes after: the whole list or table around the cursor. */
function ruleHost(model: Model, pos: number): Elem | null {
  const run = runAt(model, pos) ?? runBefore(model, pos);
  // Loose text has no block to stand after.
  let elem = run && !isBare(run.block) ? run.block : null;
  while (elem?.parent && !(elem.parent.role === "root" || ["blockquote", "section", "article", "main"].includes(elem.parent.tag))) elem = elem.parent;
  return elem;
}

/** Adds a rule and returns where the cursor goes, in the changed source. */
export function addRule(model: Model, patch: Patch, pos: number): number {
  const run = runAt(model, pos) ?? runBefore(model, pos);
  const host = ruleHost(model, pos);
  if (!host) {
    const at = run ? run.to : model.body.from;
    patch.insert(at, "<hr><p></p>");
    return patch.map(at, -1) + "<hr><p>".length;
  }
  const nl = lineBreak(model, host);
  if (run && host === run.block && host.tag === "p" && isBlank(model, run)) {
    patch.insert(host.from, `<hr>${nl}`);
    return patch.map(pos, 1);
  }
  ensureClosed(patch, host);
  const next = model.runs.find((r) => r.from >= host.to);
  if (next) {
    patch.insert(host.to, `${nl}<hr>`);
    return patch.map(next.from, 1);
  }
  patch.insert(host.to, `${nl}<hr>${nl}<p></p>`);
  return patch.map(host.to, -1) + `${nl}<hr>${nl}<p>`.length;
}
