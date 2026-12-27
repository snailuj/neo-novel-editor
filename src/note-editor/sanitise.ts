// Reduces clipboard HTML to the few things a note keeps. The input is parsed by
// parse5, never by the browser, so nothing in it loads or runs.

import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { escapeAttr, escapeText } from './markup.ts';

type P5Node = DefaultTreeAdapterMap["node"];
type P5Element = DefaultTreeAdapterMap["element"];

export type Block =
  | { tag: "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6"; html: string }
  /** Whole, its own tags included. */
  | { tag: "table"; html: string }
  | { tag: "ul" | "ol"; items: string[] }
  | { tag: "blockquote"; blocks: Block[] };

const DROPPED = new Set("script style head title meta link template noscript iframe object embed svg math img video audio select textarea".split(" "));
const INLINE: Record<string, string> = { strong: "strong", b: "strong", em: "em", i: "em", code: "code", s: "s", del: "s", strike: "s" };
const PASSED_THROUGH = new Set("a span font u ins mark small sub sup abbr cite q kbd samp var time dfn label big tt".split(" "));

const attr = (node: P5Element, name: string): string | undefined => node.attrs.find((a) => a.name === name)?.value;

/** Web and mail links and paths to other notes; nothing that carries a payload. */
export function safeHref(href: string): boolean {
  // a browser drops control characters from a link's scheme, so they are dropped here too
  // eslint-disable-next-line no-control-regex
  const scheme = /^\s*([a-z][a-z\d+.-]*):/i.exec(href.replace(/[\u0000-\u001f]/g, ""));
  return !scheme || ["http", "https", "mailto"].includes(scheme[1]!.toLowerCase());
}

interface Sink {
  blocks: Block[];
  /** Inline content waiting for its paragraph. */
  text: string;
  tag: "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
}

function flush(sink: Sink): void {
  const html = sink.text.replace(/ {2,}/g, " ").replace(/^(?:\s|<br>)+|(?:\s|<br>)+$/g, "");
  if (html) sink.blocks.push({ tag: sink.tag, html });
  sink.text = "";
  sink.tag = "p";
}

const children = (node: P5Node): P5Node[] => ("childNodes" in node ? node.childNodes : []);

function wrapInline(node: P5Element, inner: string): string {
  const tag = node.tagName;
  // Google Docs wraps a whole selection in a <b> that says it is not bold.
  if (tag === "b" && /font-weight\s*:\s*(?:normal|400)/i.test(attr(node, "style") ?? "")) return inner;
  if (inner === "") return "";
  if (tag === "a") {
    const href = attr(node, "href");
    return href !== undefined && safeHref(href) ? `<a href="${escapeAttr(href)}">${inner}</a>` : inner;
  }
  const kept = INLINE[tag];
  return kept ? `<${kept}>${inner}</${kept}>` : inner;
}

const isInline = (tag: string): boolean => tag in INLINE || PASSED_THROUGH.has(tag);

const hasBlockInside = (node: P5Node): boolean =>
  children(node).some((c) => "tagName" in c && ((!isInline(c.tagName) && c.tagName !== "br" && !DROPPED.has(c.tagName)) || hasBlockInside(c)));

/** What an item or a cell holds, on lines of its own. */
const linesOf = (blocks: Block[]): string =>
  blocks.map((b) => ("html" in b ? b.html : write(b))).join("<br>").replace(/<br>(?=<[uo]l>)/g, "");

const ROWS = new Set(["table", "thead", "tfoot", "tbody", "tr"]);

/** A table with its rows and cells, and nothing else of its tags. */
function table(node: P5Element): string {
  const tag = node.tagName;
  if (!ROWS.has(tag)) {
    const spans = ["colspan", "rowspan"].map((name) => (/^\d+$/.test(attr(node, name) ?? "") ? ` ${name}="${attr(node, name)}"` : ""));
    return `<${tag}${spans.join("")}>${linesOf(blocksOf(children(node)))}</${tag}>`;
  }
  const inside = children(node).flatMap((c) => ("tagName" in c && (ROWS.has(c.tagName) || /^(?:td|th|caption)$/.test(c.tagName)) ? [table(c)] : []));
  if (tag === "tbody") return inside.join("\n");
  return tag === "tr" ? `<tr>${inside.join("")}</tr>` : `<${tag}>\n${inside.join("\n")}\n</${tag}>`;
}

function list(node: P5Element, sink: Sink): void {
  const items: string[] = [];
  for (const child of children(node)) {
    if (!("tagName" in child)) continue;
    const inner = blocksOf(children(child));
    const html = linesOf(inner);
    if (child.tagName === "li") items.push(html);
    else if (items.length) items.push(`${items.pop()}${inner.map(write).join("")}`);
  }
  if (items.length) sink.blocks.push({ tag: node.tagName as "ul" | "ol", items });
}

function walk(node: P5Node, sink: Sink): void {
  if (node.nodeName === "#text" && "value" in node) {
    sink.text += escapeText(node.value.replace(/[ \t\r\n\f]+/g, " "));
    return;
  }
  if (!("tagName" in node) || DROPPED.has(node.tagName)) return;
  const tag = node.tagName;
  if (tag === "br") sink.text += "<br>";
  else if (isInline(tag) && !hasBlockInside(node)) {
    const before = sink.text;
    sink.text = "";
    for (const child of children(node)) walk(child, sink);
    sink.text = before + wrapInline(node, sink.text);
  } else if (isInline(tag)) for (const child of children(node)) walk(child, sink);
  else block(node, sink);
}

function block(node: P5Element, sink: Sink): void {
  const tag = node.tagName;
  flush(sink);
  if (tag === "ul" || tag === "ol") list(node, sink);
  else if (tag === "table") sink.blocks.push({ tag, html: table(node) });
  else if (tag === "blockquote") {
    const blocks = blocksOf(children(node));
    if (blocks.length) sink.blocks.push({ tag: "blockquote", blocks });
  } else {
    if (/^h[1-6]$/.test(tag)) sink.tag = tag as Sink["tag"];
    for (const child of children(node)) walk(child, sink);
    flush(sink);
  }
}

function blocksOf(nodes: P5Node[]): Block[] {
  const sink: Sink = { blocks: [], text: "", tag: "p" };
  for (const node of nodes) walk(node, sink);
  flush(sink);
  return sink.blocks;
}

/** Every table's parts as boxes, so that what each cell holds is a line of its own. */
const untabled = (nodes: P5Node[]): P5Node[] =>
  nodes.map((n) => ("tagName" in n ? { ...n, tagName: /^(?:table|caption|thead|tbody|tfoot|tr|td|th)$/.test(n.tagName) ? "div" : n.tagName, childNodes: untabled(children(n)) as P5Element["childNodes"] } : n));

/** The blocks of some HTML. A table's cell holds no other table, so there one is its words. */
export const sanitise = (html: string, inCell = false): Block[] => {
  const nodes = parseFragment(html).childNodes;
  return blocksOf(inCell ? untabled(nodes) : nodes);
};

/** Plain text: a blank line starts a paragraph, a single newline breaks the line. */
export function textBlocks(text: string): Block[] {
  return text
    .replace(/\r/g, "")
    .split(/\n[ \t]*\n+/)
    .filter((part) => part.trim() !== "")
    .map((part) => ({ tag: "p", html: escapeText(part.replace(/^\n+|\n+$/g, "")).replace(/\n/g, "<br>") }));
}

export function write(block: Block): string {
  if ("items" in block) return `<${block.tag}>\n${block.items.map((item) => `<li>${item}</li>`).join("\n")}\n</${block.tag}>`;
  if ("blocks" in block) return `<blockquote>${block.blocks.map(write).join("\n")}</blockquote>`;
  return block.tag === "table" ? block.html : `<${block.tag}>${block.html}</${block.tag}>`;
}
