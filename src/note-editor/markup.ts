// Small writers of markup, and the patch steps every edit shares.

import type { Elem, Model } from './model.ts';
import type { Patch } from './patch.ts';
import { WIKI } from './wiki.ts';

/** Only what would be read as markup; anything else stays as typed. */
export const escapeText = (text: string): string => text.replace(/\r/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;");

export const escapeAttr = (value: string): string => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export const openTag = (model: Model, elem: Elem): string => model.source.slice(elem.from, elem.openTo);

export const closeTag = (elem: Elem): string => (elem.tag === WIKI ? "]]" : `</${elem.tag}>`);

/** A copy of an element's open tag for a second element, which may not share its id. */
export function openWithoutId(model: Model, elem: Elem): string {
  const at = elem.attrRanges["id"];
  if (!at) return openTag(model, elem);
  return model.source.slice(elem.from, at.from).replace(/\s+$/, "") + model.source.slice(at.to, elem.openTo);
}

/** The line break between blocks, with the indent of the block being copied. */
export function lineBreak(model: Model, elem: Pick<Elem, "from">): string {
  const { source } = model;
  const start = source.lastIndexOf("\n", elem.from - 1) + 1;
  const lead = source.slice(start, elem.from);
  return (source.includes("\r\n") ? "\r\n" : "\n") + (/^[ \t]*$/.test(lead) ? lead : "");
}

export function ensureClosed(patch: Patch, elem: Elem): void {
  if (!elem.closed) patch.insert(elem.closeFrom, `</${elem.tag}>`);
}

export function rename(patch: Patch, elem: Elem, tag: string): void {
  patch.delete(elem.from + 1, elem.from + 1 + elem.tag.length);
  patch.insert(elem.from + 1, tag);
  if (!elem.closed) {
    patch.insert(elem.closeFrom, `</${tag}>`);
    return;
  }
  patch.delete(elem.closeFrom + 2, elem.closeFrom + 2 + elem.tag.length);
  patch.insert(elem.closeFrom + 2, tag);
}

/** Start of the layout line break before `pos`, so a removed block leaves no blank line. */
export function lineStart(source: string, pos: number): number {
  const lead = /(?:\r?\n)[ \t]*$/.exec(source.slice(Math.max(0, pos - 200), pos));
  return lead ? pos - lead[0].length : pos;
}

/** Removes an element and the line break that set it apart. */
export function removeElem(patch: Patch, elem: Elem): void {
  const from = lineStart(patch.source, elem.from);
  const after = from === elem.from ? /^\r?\n[ \t]*/.exec(patch.source.slice(elem.to, elem.to + 200)) : null;
  patch.delete(from, elem.to + (after ? after[0].length : 0));
}

export function removeOpen(patch: Patch, elem: Elem): void {
  const after = /^[ \t]*\r?\n[ \t]*/.exec(patch.source.slice(elem.openTo, elem.openTo + 200));
  patch.delete(elem.from, elem.openTo + (after ? after[0].length : 0));
}

export function removeClose(patch: Patch, elem: Elem): void {
  if (elem.to > elem.closeFrom) patch.delete(lineStart(patch.source, elem.closeFrom), elem.to);
}

export const isBlankSource = (source: string): boolean => source.replace(/<!--[\s\S]*?-->/g, "").trim() === "";
