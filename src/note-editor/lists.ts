// Moving items out of lists and paragraphs out of quotes. Each splits the
// wrapper around the moved block and never rewrites the block's content.

import { ensureClosed, isBlankSource, lineBreak, lineStart, openWithoutId, removeClose, removeOpen, rename } from './markup.ts';
import type { Elem, Model } from './model.ts';
import type { Patch } from './patch.ts';

const items = (list: Elem): Elem[] => list.children.filter((c) => c.tag === "li");

const isCheckbox = (e: Elem | undefined): e is Elem => e?.tag === "input" && e.attrs["type"]?.toLowerCase() === "checkbox";

export function removeCheckbox(patch: Patch, li: Elem): void {
  const box = li.children[0];
  if (!isCheckbox(box)) return;
  patch.delete(box.from, patch.source[box.to] === " " ? box.to + 1 : box.to);
}

/** Turns a list item's tags into those of a top-level block. */
function convertItem(model: Model, patch: Patch, li: Elem, tag: string): void {
  removeCheckbox(patch, li);
  const block = li.children.find((c) => c.role === "text" || c.role === "flow" || c.role === "block");
  if (!block) {
    rename(patch, li, tag);
    return;
  }
  const own = model.runs.find((r) => r.block === li && r.to <= block.from && r.to > r.from);
  if (!own) {
    // The item only wraps blocks, so the wrapper goes and they stay.
    removeOpen(patch, li);
    removeClose(patch, li);
    return;
  }
  patch.delete(li.from + 1, li.from + 3);
  patch.insert(li.from + 1, tag);
  patch.insert(own.to, `</${tag}>`);
  removeClose(patch, li);
}

/** Takes consecutive items out of their list, splitting it around them. */
export function unlist(model: Model, patch: Patch, picked: Elem[], tag: string): void {
  const list = picked[0]!.parent!;
  const all = items(list);
  const first = picked[0]!;
  const last = picked.at(-1)!;
  ensureClosed(patch, list);
  const nl = lineBreak(model, list);
  const before = first !== all[0];
  const after = last !== all.at(-1);
  if (before) patch.insert(lineStart(model.source, first.from), `${nl}</${list.tag}>`);
  else removeOpen(patch, list);
  for (const li of picked) convertItem(model, patch, li, tag);
  if (after) patch.insert(last.to, `${nl}${openWithoutId(model, list)}`);
  else removeClose(patch, list);
}

/** Whether text ending an item and text of its host's own come next to each other once the list between goes. */
function textMeets(model: Model, li: Elem, host: Elem): boolean {
  const i = model.runs.findLastIndex((r) => r.to <= li.closeFrom);
  const [own, next] = [model.runs[i], model.runs[i + 1]];
  return own?.block === li && next?.block === host && !model.blocks.some((b) => b.from >= own.to && b.to <= next.from);
}

/** Moves a nested item one level out, taking the items after it with it. */
export function outdent(model: Model, patch: Patch, li: Elem): void {
  const list = li.parent!;
  const host = list.parent!;
  const all = items(list);
  const index = all.indexOf(li);
  const nl = lineBreak(model, li);
  const later = index < all.length - 1;
  const trailing = !isBlankSource(model.source.slice(list.to, host.closeFrom));
  if (later) ensureClosed(patch, list);
  ensureClosed(patch, later || trailing ? host : li);
  if (index > 0) patch.insert(li.from, `</${list.tag}></${host.tag}>${nl}`);
  else {
    patch.delete(list.from, list.openTo);
    patch.insert(list.from, `</${host.tag}>${nl}`);
  }
  if (!later) removeClose(patch, list);
  if (later || trailing) {
    // The items or text that followed now belong inside the moved item.
    patch.delete(li.closeFrom, li.to);
    if (later) patch.insert(li.to, openWithoutId(model, list));
    else if (textMeets(model, li, host)) patch.insert(li.closeFrom, "<br>");
  } else removeClose(patch, host);
}

/** Moves a paragraph out of the quote around it, splitting the quote. */
export function liftFromQuote(model: Model, patch: Patch, p: Elem): void {
  const quote = p.parent!;
  const nl = lineBreak(model, quote);
  ensureClosed(patch, p);
  ensureClosed(patch, quote);
  const before = !isBlankSource(model.source.slice(quote.openTo, p.from));
  const after = !isBlankSource(model.source.slice(p.to, quote.closeFrom));
  if (before) patch.insert(p.from, `</${quote.tag}>${nl}`);
  else removeOpen(patch, quote);
  if (after) patch.insert(p.to, `${nl}${openWithoutId(model, quote)}`);
  else removeClose(patch, quote);
}
