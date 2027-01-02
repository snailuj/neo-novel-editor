// Reads a note's source into the structure the editor works on: runs of inline
// content, the elements around and inside them, and the blocks shown inert.
// Everything is a range into the source, because the source is what gets
// edited; the parse tree is never written back.

import { defaultTreeAdapter, html, parse, parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { addTypedLinks } from './wiki.ts';

type P5Node = DefaultTreeAdapterMap["node"];
type P5Element = DefaultTreeAdapterMap["element"];

export interface Range {
  from: number;
  to: number;
}

/**
 * root: the body. text: a block that holds runs. flow: a wrapper around blocks.
 * inline: formatting inside a run. atom: one visible unit inside a run.
 * block: a whole block shown as one thing (hr, table, div and the like).
 */
export type Role = "root" | "text" | "flow" | "inline" | "atom" | "block";

export interface Elem {
  tag: string;
  role: Role;
  from: number;
  /** End of the open tag. */
  openTo: number;
  /** Start of the close tag; equals `to` when there is none. */
  closeFrom: number;
  to: number;
  /** False when the end tag was left implied. */
  closed: boolean;
  isVoid: boolean;
  attrs: Record<string, string>;
  attrRanges: Record<string, Range>;
  parent: Elem | null;
  children: Elem[];
}

/** True for text written straight into a wrapper, with no block of its own. */
export const isBare = (block: Elem): boolean => block.role !== "text";

export interface Run extends Range {
  block: Elem;
  pre: boolean;
  /** The checkbox that makes this list item a task. It sits before the run. */
  task: Elem | null;
  /** Inline elements and atoms inside the run, in document order. */
  inlines: Elem[];
}

export interface Model {
  source: string;
  title: string | null;
  meta: [string, string][];
  body: Range;
  root: Elem;
  /** Every element in the body with a place in the source, in document order. */
  elements: Elem[];
  runs: Run[];
  /** hr and inert blocks, in document order. */
  blocks: Elem[];
  comments: Range[];
  /** Set when this model was moved on from the last one: the only run that changed. */
  edited?: Run;
  /** The same for a table: the only one that changed. */
  editedTable?: Elem;
  /** Reads a changed source the way this one was read: as a note, or as one table cell. */
  read(source: string): Model;
}

type P5Location = NonNullable<P5Element["sourceCodeLocation"]>;

const TEXT = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "blockquote", "figcaption", "pre"]);
const FLOW = new Set(["ul", "ol", "figure", "section", "article", "main", "header", "footer", "aside", "nav"]);
/** Tags that go round words of one line. */
export const INLINE = new Set(
  ("a abbr b bdi bdo cite code data del dfn em i ins kbd mark q rp rt ruby s samp small span strike strong " +
    "sub sup time u var font big tt label").split(" "),
);
const OPAQUE_BLOCKS = new Set(["table", "div", "details", "form", "fieldset", "dl", "dialog", "address", "menu", "hr"]);
/** True for tags that make blocks of their own, which never sit inside a run. */
export const isBlockTag = (tag: string): boolean => TEXT.has(tag) || FLOW.has(tag) || OPAQUE_BLOCKS.has(tag);
export const VOID = new Set("area base br col embed hr img input link meta source track wbr".split(" "));

function roleOf(node: P5Element, parent: Elem): Role {
  const tag = node.tagName;
  const html = node.namespaceURI === "http://www.w3.org/1999/xhtml";
  if (html) {
    if (TEXT.has(tag)) return "text";
    if (FLOW.has(tag)) return "flow";
    if (INLINE.has(tag)) return "inline";
    if (tag === "br" || tag === "img" || tag === "wbr") return "atom";
    if (tag === "input" && attrOf(node, "type")?.toLowerCase() === "checkbox") return "atom";
    if (OPAQUE_BLOCKS.has(tag)) return "block";
  }
  return parent.role === "root" || parent.role === "flow" ? "block" : "atom";
}

function attrOf(node: P5Element, name: string): string | undefined {
  return node.attrs.find((a) => a.name === name)?.value;
}

/** True for elements with no content to edit, self-closed foreign ones included. */
function hasNoContent(node: P5Element, loc: P5Location): boolean {
  if (VOID.has(node.tagName)) return true;
  return node.namespaceURI !== "http://www.w3.org/1999/xhtml" && !loc.endTag && loc.endOffset === loc.startTag!.endOffset;
}

/** An element's place in the source, clamped inside its parent's content. */
function elementFor(source: string, node: P5Element, parent: Elem, floor: number): Elem | null {
  const loc = node.sourceCodeLocation;
  if (!loc?.startTag) return null;
  // Error recovery can duplicate an element or move it; a range that leaves
  // its parent or overlaps a sibling would let an edit cut a tag in half.
  if (loc.startOffset < floor || loc.startTag.endOffset > parent.closeFrom) return null;
  const openTo = loc.startTag.endOffset;
  const isVoid = hasNoContent(node, loc);
  const end = loc.endTag && loc.endTag.endOffset <= parent.closeFrom ? loc.endTag : null;
  const to = isVoid ? openTo : end ? end.endOffset : impliedEnd(source, openTo, Math.min(loc.endOffset, parent.closeFrom));
  const attrRanges: Record<string, Range> = {};
  for (const [name, at] of Object.entries(loc.attrs ?? {})) attrRanges[name] = { from: at.startOffset, to: at.endOffset };
  return {
    tag: node.tagName,
    role: roleOf(node, parent),
    from: loc.startOffset,
    openTo,
    closeFrom: isVoid ? openTo : end ? end.startOffset : to,
    to,
    closed: isVoid || end !== null,
    isVoid,
    attrs: Object.fromEntries(node.attrs.map((a) => [a.name, a.value])),
    attrRanges,
    parent,
    children: [],
  };
}

/** An implied end tag belongs right after the content, not after the layout. */
function impliedEnd(source: string, from: number, to: number): number {
  const content = source.slice(from, Math.max(from, to));
  const layout = /[ \t\r\f]*\n[ \t\r\n\f]*$/.exec(content);
  return from + (layout ? layout.index : content.length);
}

function childNodes(node: P5Node): P5Node[] {
  return "childNodes" in node ? node.childNodes : [];
}

/** Builds the element tree under `parent`, skipping nodes the parser implied. */
function grow(source: string, node: P5Node, parent: Elem, out: Elem[]): void {
  for (const child of childNodes(node)) {
    if (!("tagName" in child)) continue;
    const floor = parent.children.at(-1)?.to ?? parent.openTo;
    const elem = elementFor(source, child, parent, floor);
    if (!elem) {
      grow(source, child, parent, out);
      continue;
    }
    parent.children.push(elem);
    out.push(elem);
    // Opaque content is never edited, so its insides are not modelled.
    if (elem.role !== "block" && elem.role !== "atom") {
      grow(source, child, elem, out);
      demoteWrapper(elem, out);
    }
  }
}

/** A link or span around whole blocks cannot sit inside a run. */
function demoteWrapper(elem: Elem, out: Elem[]): void {
  if (elem.role !== "inline") return;
  if (!elem.children.some((c) => c.role === "text" || c.role === "flow" || c.role === "block")) return;
  elem.role = "block";
  out.length = out.indexOf(elem) + 1;
  elem.children = [];
}

function find(node: P5Node, tag: string): P5Element | null {
  for (const child of childNodes(node)) {
    if ("tagName" in child && child.tagName === tag) return child;
    const inner = find(child, tag);
    if (inner) return inner;
  }
  return null;
}

function bodyRange(source: string, html: P5Element | null, head: P5Element | null, body: P5Element | null): Range {
  const loc = body?.sourceCodeLocation;
  let from = loc?.startTag?.endOffset ?? -1;
  if (from < 0) {
    const ends = [head, ...(head ? head.childNodes : [])].map((n) => (n && "tagName" in n ? (n.sourceCodeLocation?.endOffset ?? 0) : 0));
    ends.push(html?.sourceCodeLocation?.startTag?.endOffset ?? 0);
    const doctype = /^\uFEFF?\s*<!doctype[^>]*>/i.exec(source);
    ends.push(doctype ? doctype[0].length : source.startsWith("\uFEFF") ? 1 : 0);
    from = Math.max(...ends);
  }
  let to = loc?.endTag?.startOffset ?? -1;
  if (to < from) {
    const tail = /<\/(?:body|html)\s*>(?:\s|<!--[\s\S]*?-->|<\/html\s*>)*$/i.exec(source);
    to = tail && tail.index >= from ? tail.index : source.length;
  }
  return { from, to };
}

const LEADING = /^(?:[ \t\f]*(?:[\r\n][ \t\r\n\f]*|<!--[\s\S]*?-->))+/;
const TRAILING = /(?:[ \t\f]*[\r\n][ \t\r\n\f]*|[ \t\r\n\f]*<!--(?:(?!-->)[\s\S])*-->[ \t\r\n\f]*)+$/;

/** A segment without the layout whitespace and comments at its edges. */
function trimmed(source: string, from: number, to: number): Range {
  const lead = LEADING.exec(source.slice(from, to));
  const start = from + (lead ? lead[0].length : 0);
  const trail = TRAILING.exec(source.slice(start, to));
  return { from: start, to: trail ? start + trail.index : to };
}

interface Walk {
  source: string;
  runs: Run[];
  blocks: Elem[];
}

function descendants(elem: Elem, out: Elem[]): Elem[] {
  out.push(elem);
  for (const child of elem.children) descendants(child, out);
  return out;
}

function addRun(walk: Walk, block: Elem, range: Range, pre: boolean, task: Elem | null, inside: Elem[]): void {
  const inlines: Elem[] = [];
  for (const child of inside) if (child.from >= range.from && child.to <= range.to) descendants(child, inlines);
  walk.runs.push({ ...range, block, pre, task, inlines });
}

/** The checkbox opening a list item, if it has one, and where the text starts. */
function taskOf(source: string, li: Elem): { task: Elem; start: number } | null {
  const first = li.children[0];
  if (li.tag !== "li" || first?.tag !== "input" || first.attrs["type"]?.toLowerCase() !== "checkbox") return null;
  if (source.slice(li.openTo, first.from).replace(/<!--[\s\S]*?-->/g, "").trim() !== "") return null;
  return { task: first, start: source[first.to] === " " ? first.to + 1 : first.to };
}

function preStart(source: string, elem: Elem): number {
  if (elem.tag !== "pre") return elem.openTo;
  // The parser drops a newline straight after <pre>, so it is not text.
  const skip = /^\r?\n/.exec(source.slice(elem.openTo, elem.openTo + 2));
  return elem.openTo + (skip ? skip[0].length : 0);
}

const isBlockLevel = (elem: Elem): boolean => elem.role === "text" || elem.role === "flow" || elem.role === "block";

/** Splits one container's content into runs, then does the same below it. */
function walkContainer(walk: Walk, elem: Elem, pre: boolean): void {
  const inPre = pre || elem.tag === "pre";
  const task = taskOf(walk.source, elem);
  let start = task ? task.start : preStart(walk.source, elem);
  let inside: Elem[] = [];
  let emitted = 0;
  const emit = (end: number, next: Elem | null) => {
    const range = inPre ? { from: start, to: Math.max(start, end) } : trimmed(walk.source, start, Math.max(start, end));
    const first = emitted === 0;
    const wantsEmpty = first && elem.role === "text" && (next ? elem.tag === "li" && next.role === "flow" : !elem.children.some(isBlockLevel));
    if (range.to > range.from) addRun(walk, elem, range, inPre, first ? (task?.task ?? null) : null, inside);
    else if (wantsEmpty) addRun(walk, elem, { from: start, to: start }, inPre, task?.task ?? null, []);
    else return;
    emitted++;
  };
  for (const child of elem.children) {
    if (child === task?.task) continue;
    if (!isBlockLevel(child)) {
      inside.push(child);
      continue;
    }
    emit(child.from, child);
    inside = [];
    if (child.role === "block") walk.blocks.push(child);
    else walkContainer(walk, child, inPre);
    start = child.to;
  }
  emit(elem.closeFrom, null);
}

function headFacts(source: string, doc: P5Node): { title: string | null; meta: [string, string][] } {
  let title: string | null = null;
  const meta: [string, string][] = [];
  const visit = (node: P5Node) => {
    if ("tagName" in node) {
      if (node.tagName === "body" || node.tagName === "svg") return;
      if (node.tagName === "title" && title === null) title = node.childNodes.map((c) => ("value" in c ? c.value : "")).join("").trim();
      const name = attrOf(node, "name");
      const content = attrOf(node, "content");
      if (node.tagName === "meta" && name !== undefined && content !== undefined) meta.push([name, content]);
    }
    for (const child of childNodes(node)) visit(child);
  };
  visit(doc);
  return { title, meta };
}

export function commentsIn(source: string, body: Range): Range[] {
  const found: Range[] = [];
  const pattern = /<!--[\s\S]*?-->/g;
  pattern.lastIndex = body.from;
  for (let m = pattern.exec(source); m && m.index < body.to; m = pattern.exec(source)) found.push({ from: m.index, to: m.index + m[0].length });
  return found;
}

export function parseModel(source: string): Model {
  const doc = parse(source, { sourceCodeLocationInfo: true });
  const htmlNode = find(doc, "html");
  const headNode = htmlNode ? find(htmlNode, "head") : null;
  const bodyNode = htmlNode ? find(htmlNode, "body") : null;
  const body = bodyRange(source, htmlNode, headNode, bodyNode);
  const root: Elem = {
    tag: "body", role: "root", from: body.from, openTo: body.from, closeFrom: body.to, to: body.to,
    closed: true, isVoid: false, attrs: {}, attrRanges: {}, parent: null, children: [],
  };
  const elements: Elem[] = [];
  if (bodyNode) grow(source, bodyNode, root, elements);
  const walk: Walk = { source, runs: [], blocks: [] };
  walkContainer(walk, root, false);
  if (walk.runs.length === 0 && walk.blocks.length === 0) addRun(walk, root, { from: body.from, to: body.from }, false, null, []);
  return withTypedLinks({ source, ...headFacts(source, doc), body, root, elements, runs: walk.runs, blocks: walk.blocks, comments: commentsIn(source, body), read: parseModel });
}

function withTypedLinks(model: Model): Model {
  addTypedLinks(model);
  return model;
}

/** True for the content of one table cell, which is a single run and holds no blocks. */
export const isCell = (model: Model): boolean => model.root.role === "text";

/** What lies between a cell's tags, as a note of one block that cannot be split or left. */
export function parseCell(source: string): Model {
  const doc = parseFragment(defaultTreeAdapter.createElement("td", html.NS.HTML, []), source, { sourceCodeLocationInfo: true });
  const root: Elem = {
    tag: "td", role: "text", from: 0, openTo: 0, closeFrom: source.length, to: source.length,
    closed: true, isVoid: false, attrs: {}, attrRanges: {}, parent: null, children: [],
  };
  const elements: Elem[] = [];
  grow(source, doc, root, elements);
  const walk: Walk = { source, runs: [], blocks: [] };
  walkContainer(walk, root, false);
  const body = { from: 0, to: source.length };
  return withTypedLinks({ source, title: null, meta: [], body, root, elements, runs: walk.runs, blocks: walk.blocks, comments: commentsIn(source, body), read: parseCell });
}
