// Draws a block the editor does not edit. The DOM is built element by element
// from an allowlist: the note's markup is never handed to the browser's parser,
// so nothing in it can run or fetch.

import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import type { EditorView } from '@codemirror/view';
import { dressing, isMissing, noteHost, type NoteHost } from './host.ts';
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

/** A link looks the same here as in the text, and keeps its address only where a press may follow it. */
function linkLook(el: Element, href: string, host: NoteHost): void {
  const safe = href !== "" && safeHref(href);
  el.setAttribute("class", safe && isMissing(host, href) ? "hne-link hne-link-missing" : "hne-link");
  if (!safe) return;
  el.setAttribute("data-href", href);
  el.setAttribute("title", href);
}

function placeholder(document: Document, tag: string): HTMLElement {
  const note = document.createElement("span");
  note.className = "hne-inert";
  note.textContent = `<${tag}>`;
  return note;
}

function build(document: Document, node: P5Node, host: NoteHost, out: Node): void {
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
    out.appendChild(imageElement(document, attr("src"), attr("alt"), host));
    return;
  }
  const el = svg ? document.createElementNS(SVG_NS, node.tagName) : document.createElement(tag === "a" ? "span" : tag);
  if (tag === "a") linkLook(el, node.attrs.find((a) => a.name === "href")?.value ?? "", host);
  copyAttributes(node, el, svg ? SVG_ATTRS : HTML_ATTRS);
  if (tag === "details") el.setAttribute("open", "");
  for (const child of node.childNodes) build(document, child, host, el);
  out.appendChild(el);
}

export function renderInert(document: Document, source: string, host: NoteHost): DocumentFragment {
  const out = document.createDocumentFragment();
  for (const node of parseFragment(source).childNodes) build(document, node, host, out);
  return out;
}

/** The same with what the page makes of the words. */
export function drawWords({ dom, state }: EditorView, source: string): DocumentFragment {
  const out = renderInert(dom.ownerDocument, source, state.facet(noteHost));
  for (const dress of state.facet(dressing)) dress(out, source);
  return out;
}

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
