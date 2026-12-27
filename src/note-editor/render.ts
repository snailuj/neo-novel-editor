// Draws a block the editor does not edit. The DOM is built element by element
// from an allowlist: the note's markup is never handed to the browser's parser,
// so nothing in it can run or fetch.

import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import type { EditorView } from '@codemirror/view';
import { ARROW, dressing, linkLook, noteHost, type NoteHost } from './host.ts';
import { safeHref } from './sanitise.ts';

type P5Node = DefaultTreeAdapterMap["node"];
type P5Element = DefaultTreeAdapterMap["element"];

const SVG_NS = "http://www.w3.org/2000/svg";

const HTML_TAGS = new Set(
  ("a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup data dd del details dfn div dl dt em " +
    "figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark menu nav ol p pre q rp rt ruby s samp " +
    "section small span strike strong sub summary sup table tbody td tfoot th thead time tr u ul var wbr font big tt label").split(" "),
);
const SVG_TAGS = new Set(
  "svg g path rect circle ellipse line polyline polygon text tspan defs lineargradient radialgradient stop marker clippath mask pattern symbol title desc".split(" "),
);
const HTML_ATTRS = new Set("alt colspan dir headers height lang open reversed rowspan scope span start title value width".split(" "));
const SVG_ATTRS = new Set(
  ("viewbox d x y x1 y1 x2 y2 cx cy r rx ry dx dy points transform fill stroke stroke-width stroke-linecap stroke-linejoin " +
    "stroke-dasharray opacity fill-opacity stroke-opacity fill-rule width height font-size font-family font-weight text-anchor " +
    "dominant-baseline offset stop-color stop-opacity gradientunits gradienttransform preserveaspectratio").split(" "),
);

function copyAttributes(from: P5Element, to: Element, allowed: Set<string>): void {
  for (const attr of from.attrs) {
    const name = attr.name.toLowerCase();
    // url(...) is how presentation attributes reach outside the document.
    if (!allowed.has(name) || /url\s*\(|\\/i.test(attr.value)) continue;
    to.setAttribute(attr.name, attr.value);
  }
}

export function imageElement(document: Document, src: string, alt: string, host: NoteHost): HTMLElement {
  const url = src ? host.resourceUrl(src) : null;
  if (url === null) {
    const missing = document.createElement("span");
    missing.className = "hne-img-missing";
    missing.textContent = alt || src || "image";
    return missing;
  }
  const img = document.createElement("img");
  img.className = "hne-img";
  img.alt = alt;
  img.src = url;
  return img;
}

interface Drawing {
  host: NoteHost;
  names: ReadonlyMap<number, string> | undefined;
}

/** The last thing a link shows: a line break or a space after it would put an arrow alone on a line. */
function lastShown(within: Node): ChildNode | null {
  for (let node = within.lastChild; node; node = node.previousSibling) {
    if (node.nodeType === 3 ? !node.textContent!.trim() : /^w?br$/i.test(node.nodeName)) continue;
    const shown = node.hasChildNodes() ? lastShown(node) : node;
    if (shown) return shown;
  }
  return null;
}

function addArrow(link: Element): void {
  let last = lastShown(link);
  if (!last) return;
  if (last.nodeType === 3 && /\s$/.test(last.textContent!)) (last as Text).splitText((last as Text).data.trimEnd().length);
  // outside code and its box, as in the text
  while (!last.nextSibling && last.parentElement !== link) last = last.parentElement!;
  const arrow = link.ownerDocument.createElement("span");
  arrow.className = ARROW;
  last.replaceWith(arrow);
  arrow.append(last);
}

/** A link looks the same here as in the text, and keeps its address only where a press may follow it. */
function drawLink(el: Element, node: P5Element, { host, names }: Drawing): void {
  const name = names?.get(node.sourceCodeLocation?.startOffset ?? -1);
  const href = node.attrs.find((a) => a.name === "href")?.value ?? "";
  const to = name === undefined ? href !== "" && safeHref(href) && { href } : { name };
  const look = to ? linkLook(host, to) : { class: "hne-link", attributes: {}, arrow: false };
  el.setAttribute("class", look.class);
  for (const [key, value] of Object.entries(look.attributes)) el.setAttribute(key, value);
  if (look.arrow) addArrow(el);
}

function placeholder(document: Document, tag: string): HTMLElement {
  const note = document.createElement("span");
  note.className = "hne-inert";
  note.textContent = `<${tag}>`;
  return note;
}

function build(document: Document, node: P5Node, drawing: Drawing, out: Node): void {
  if (node.nodeName === "#text" && "value" in node) {
    out.appendChild(document.createTextNode(node.value));
    return;
  }
  if (!("tagName" in node)) return;
  const tag = node.tagName.toLowerCase();
  const svg = node.namespaceURI === SVG_NS;
  if (!(svg ? SVG_TAGS : HTML_TAGS).has(tag)) {
    out.appendChild(placeholder(document, tag));
    return;
  }
  if (tag === "img" && !svg) {
    const attr = (name: string) => node.attrs.find((a) => a.name === name)?.value ?? "";
    out.appendChild(imageElement(document, attr("src"), attr("alt"), drawing.host));
    return;
  }
  const el = svg ? document.createElementNS(SVG_NS, node.tagName) : document.createElement(tag === "a" ? "span" : tag);
  copyAttributes(node, el, svg ? SVG_ATTRS : HTML_ATTRS);
  if (tag === "details") el.setAttribute("open", "");
  for (const child of node.childNodes) build(document, child, drawing, el);
  if (tag === "a") drawLink(el, node, drawing);
  out.appendChild(el);
}

/** `names` holds the name each `<a>` that stands for a typed link leads to, by where it starts in the source. */
export function renderInert(document: Document, source: string, host: NoteHost, names?: ReadonlyMap<number, string>): DocumentFragment {
  const out = document.createDocumentFragment();
  const nodes = parseFragment(source, { sourceCodeLocationInfo: names !== undefined }).childNodes;
  for (const node of nodes) build(document, node, { host, names }, out);
  return out;
}

/** A block shown whole, with what the page makes of its words. */
export function drawBlock({ dom, state }: EditorView, source: string): DocumentFragment {
  const host = state.facet(noteHost);
  const out = renderInert(dom.ownerDocument, source, host);
  for (const dress of state.facet(dressing)) dress(out, source, host);
  return out;
}

/** A line's markup as it reads. */
export const textOf = (html: string): string =>
  html.replace(/<!--[\s\S]*?-->|<[^>]*>/g, "").replace(/&(?:#\d+|#[xX][\da-fA-F]+|[a-zA-Z][a-zA-Z\d]*);/g, decodeEntity);

const decoded = new Map<string, string>();

/** The character a reference such as &amp; stands for. */
export function decodeEntity(reference: string): string {
  let out = decoded.get(reference);
  if (out === undefined) {
    const node = parseFragment(reference).childNodes[0];
    out = node && "value" in node ? node.value : reference;
    decoded.set(reference, out);
  }
  return out;
}
