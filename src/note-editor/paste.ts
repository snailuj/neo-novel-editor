// Putting clipboard content into a note, and putting a selection on the
// clipboard as whole, balanced markup.

import { chain } from './chain.ts';
import { containerAt, deleteRange, insertMarkup, landing, newLineOver, splitPoint, type Edit } from './edits.ts';
import { closeTag, escapeText, lineBreak, openTag, openWithoutId } from './markup.ts';
import { isBare, isCell, type Elem, type Model, type Run } from './model.ts';
import { applyChanges, Patch } from './patch.ts';
import { decodeEntity } from './render.ts';
import { textBlocks, write, type Block } from './sanitise.ts';
import { isLink, nextUnit, openAt, outsideLink, prevUnit, runAt, snap } from './units.ts';
import { isBareWiki } from './wiki.ts';

/** How far before the end of some markup the cursor goes: inside its last tags. */
export const tail = (html: string): number => /(?:\s*<\/[^>]+>)*$/.exec(html)![0].length;

const edit = (patch: Patch, pos: number, offset: number): Edit => ({ changes: patch.changes(), cursor: patch.map(pos, -1) + offset });

/** Everything the blocks say, as items for a list. */
function itemsOf(blocks: Block[]): string[] {
  return blocks.flatMap((b) => ("items" in b ? b.items : "blocks" in b ? itemsOf(b.blocks) : [b.html]));
}

/** Blocks reduced to lines, for places that hold only inline content. */
const lines = (blocks: Block[]): string =>
  itemsOf(blocks)
    .join("<br>")
    .replace(/\s*<\/?(?:ul|ol|li)>\s*/g, "\n")
    .replace(/\n+/g, "<br>")
    .replace(/(?:<br>)+$/, "");

interface Parts {
  head: string;
  middle: Block[];
  last: string;
}

/** A plain paragraph at either end flows into the text it is pasted beside. */
function parts(blocks: Block[]): Parts {
  const middle = [...blocks];
  const first = middle[0];
  const head = first?.tag === "p" ? first.html : "";
  if (first?.tag === "p") middle.shift();
  const end = middle.at(-1);
  const last = end?.tag === "p" ? end.html : "";
  if (end?.tag === "p") middle.pop();
  return { head, middle, last };
}

/** The close tags, then the open tags, that split a block at `pos`. */
export function splitter(model: Model, run: Run, pos: number): { at: number; close: string; open: string } {
  const at = splitPoint(model, run, pos);
  const around = openAt(run, at);
  return {
    at,
    close: around.map(closeTag).reverse().join(""),
    open: around.map((e) => openWithoutId(model, e)).join(""),
  };
}

function intoList(model: Model, run: Run, pos: number, blocks: Block[]): Edit {
  const items = itemsOf(blocks);
  const patch = new Patch(model.source);
  const cut = splitter(model, run, pos);
  const between = `</li>${lineBreak(model, run.block)}<li>${run.task ? '<input type="checkbox"> ' : ""}`;
  // Pasted items keep their own formatting, so what is open here is closed round them.
  const body = cut.close + items.join(between);
  const html = body + cut.open;
  patch.insert(cut.at, html);
  if (!run.block.closed) patch.insert(run.block.closeFrom, "</li>");
  return edit(patch, cut.at, body.length - tail(body));
}

/** What goes in where a paragraph or heading is split, written out. `head` and `last` are words that join the text either side; `above` is all but `last`, `below` all but `head`. */
export interface Splice { all: string; above: string; middle: string; below: string; head: string; last: string }

function splice(blocks: Block[], nl: string): Splice {
  const written = (list: Block[]) => list.map(write).join(nl);
  const { head, middle, last } = parts(blocks);
  return { all: written(blocks), above: written(last ? middle : blocks), middle: written(middle), below: written(head ? blocks.slice(1) : blocks), head, last };
}

export function intoBlock(model: Model, run: Run, pos: number, { all, above, middle, below, head, last }: Splice): Edit {
  const b = run.block;
  const patch = new Patch(model.source);
  const nl = lineBreak(model, b);
  const atStart = !prevUnit(model, run, pos);
  const atEnd = !nextUnit(model, run, pos);
  if (atStart && atEnd && b.tag === "p") {
    // the line breaks round it part what comes in its place
    patch.delete(b.from, b.to);
    patch.insert(b.from, all);
    return edit(patch, b.from, all.length - tail(all));
  }
  if (!b.closed) patch.insert(b.closeFrom, `</${b.tag}>`);
  if (!head && atStart) {
    patch.insert(b.from, above + nl);
    patch.insert(pos, last);
    return last ? edit(patch, pos, last.length) : edit(patch, b.from, above.length - tail(above));
  }
  if (!last && atEnd) {
    patch.insert(pos, head);
    patch.insert(b.to, nl + below);
    return edit(patch, b.to, nl.length + below.length - tail(below));
  }
  const cut = splitter(model, run, pos);
  const upTo = `${cut.close}${head}</${b.tag}>${nl}${middle ? middle + nl : ""}${openWithoutId(model, b)}${last}`;
  patch.insert(cut.at, upTo + cut.open);
  // After pasted words, or else back inside whatever formatting was split.
  return edit(patch, cut.at, upTo.length + (last ? 0 : cut.open.length));
}

function place(model: Model, aimed: number, blocks: Block[]): Edit {
  const pos = landing(model, aimed);
  const run = runAt(model, pos);
  // A link cannot hold another: a browser would end the first where the second starts.
  const inLink = !!run && openAt(run, outsideLink(model, pos)).some(isLink);
  const inline = (html: string) => insertMarkup(model, pos, pos, inLink ? html.replace(/<\/?a\b(?:"[^"]*"|[^">])*>/g, "") : html);
  // Code takes the words and nothing else.
  if (run?.pre) return insertMarkup(model, pos, pos, escapeText(words(blocks.map(write).join("\n"))));
  if (run?.block.tag === "figcaption" || isCell(model)) return inline(lines(blocks));
  if (blocks.length === 1 && blocks[0]!.tag === "p") return inline(blocks[0]!.html);
  if (run && run.block.tag === "li") return intoList(model, run, pos, blocks);
  if (run && !isBare(run.block)) return intoBlock(model, run, pos, splice(blocks, lineBreak(model, run.block)));
  const patch = new Patch(model.source);
  const inList = ["ul", "ol"].includes(containerAt(model, pos).tag);
  const html = inList ? itemsOf(blocks).map((item) => `<li>${item}</li>`).join("\n") : blocks.map(write).join("\n");
  // Loose text in the body may be inside formatting, which blocks cannot be.
  const cut = run ? splitter(model, run, pos) : { at: pos, close: "", open: "" };
  patch.insert(cut.at, cut.close + html + cut.open);
  return edit(patch, cut.at, cut.close.length + html.length - tail(html));
}

/** Replaces the selection with blocks. */
export function insertBlocks(model: Model, from: number, to: number, blocks: Block[]): Edit {
  if (!blocks.length) return { changes: [], cursor: from };
  if (from === to) return place(model, snap(model, from, -1), blocks);
  const cleared = newLineOver(model, from, to) ?? deleteRange(model, from, to, true);
  const next = model.read(applyChanges(model.source, cleared.changes));
  return chain(model, cleared, place(next, cleared.cursor, blocks));
}

export function insertPlain(model: Model, from: number, to: number, text: string): Edit {
  const run = runAt(model, snap(model, from, -1));
  // In code, newlines are what was copied.
  if (run?.pre) return insertMarkup(model, from, to, escapeText(text));
  // Spaces at the ends of a pasted phrase are part of it.
  if (!/\n/.test(text)) return insertMarkup(model, from, to, escapeText(text));
  return insertBlocks(model, from, to, textBlocks(text));
}

/** The words of some markup, as a reader would copy them. */
function words(html: string): string {
  return html
    .replace(/<br\s*\/?>/g, "\n")
    .replace(/<!--[\s\S]*?-->|<[^>]*>/g, "")
    .replace(/&(?:#\d+|#[xX][\da-fA-F]+|[a-zA-Z][a-zA-Z\d]*);/g, decodeEntity);
}

interface Copied {
  run: Run;
  html: string;
}

/** [[Name]]s only some of whose letters lie in [a, b]: a part of a name is not that link. */
const partNames = (run: Run, a: number, b: number): Elem[] =>
  run.inlines.filter((e) => isBareWiki(e) && e.openTo < b && a < e.closeFrom && (a > e.openTo || b < e.closeFrom));

/** The source from a to b, without the brackets of those names. */
function without(source: string, a: number, b: number, names: Elem[]): string {
  let out = "";
  let at = a;
  for (const e of names) {
    for (const [from, to] of [[e.from, e.openTo], [e.closeFrom, e.to]] as const) {
      if (to <= at || from >= b) continue;
      out += source.slice(at, Math.max(at, from));
      at = Math.min(b, to);
    }
  }
  return out + source.slice(at, b);
}

function copiedRuns(model: Model, from: number, to: number): Copied[] {
  const out: Copied[] = [];
  for (const run of model.runs) {
    const a = Math.max(from, run.from);
    const b = Math.min(to, run.to);
    if (b <= a) continue;
    const part = partNames(run, a, b);
    const before = openAt(run, a).filter((e) => e.from < a && !part.includes(e)).map((e) => openTag(model, e)).join("");
    const after = openAt(run, b).filter((e) => e.to > b && !part.includes(e)).map(closeTag).reverse().join("");
    const html = before + without(model.source, a, b, part) + after;
    if (words(html) !== "") out.push({ run, html });
  }
  return out;
}

/** The selection as HTML and as text. */
export function copied(model: Model, from: number, to: number): { html: string; text: string } {
  const list = copiedRuns(model, snap(model, from, -1), snap(model, to, 1));
  const text = list.map((c) => (c.run.pre ? words(c.html) : words(c.html.replace(/\s*\n\s*/g, " ")))).join("\n");
  if (list.length === 1) return { html: list[0]!.html, text };
  let html = "";
  let wrapper = "";
  for (const { run, html: inner } of list) {
    const tag = run.block.role === "root" ? "p" : run.block.tag;
    const needs = tag === "li" ? run.block.parent!.tag : "";
    if (needs !== wrapper) html += (wrapper ? `</${wrapper}>` : "") + (needs ? `<${needs}>` : "");
    wrapper = needs;
    html += `<${tag}>${inner}</${tag}>`;
  }
  return { html: html + (wrapper ? `</${wrapper}>` : ""), text };
}
