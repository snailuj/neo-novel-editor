// A strict reader of note markup, written for the tests and sharing nothing
// with src/. It throws on anything it cannot account for.

export interface Node {
  name: string;
  from: number;
  to: number;
  children: Node[];
  /** True when the element holds something other than space and comments. */
  text: boolean;
}

const VOIDS = ["meta", "br", "img", "input", "hr", "wbr"];
const BLOCKS = ["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "table", "div", "hr", "figure", "figcaption", "details"];
const PHRASING_ONLY = ["p", "h1", "h2", "h3", "h4", "h5", "h6", "pre", "figcaption", "strong", "em", "code", "s", "a", "b", "i", "span"];

const ATTRS = `(?:\\s+[a-zA-Z][\\w:-]*(?:="[^"<]*")?)*\\s*/?`;

interface Reading {
  open: Node[];
  fail: (why: string) => never;
}

function words({ open, fail }: Reading, whole: string): void {
  if (whole === "<" || whole === "&") fail(`stray ${whole}`);
  if (whole.startsWith("<!") || whole.replace(/^\uFEFF/, "").trim() === "") return;
  const parent = open.at(-1)!;
  parent.text = true;
  if (isList(parent)) fail("text directly in a list");
}

const isList = (node: Node): boolean => node.name === "ul" || node.name === "ol";

function close({ open, fail }: Reading, name: string, to: number): void {
  const parent = open.at(-1)!;
  if (parent.name !== name) fail(`</${name}> closes <${parent.name}>`);
  parent.to = to;
  open.pop();
}

/** Where an element may not stand. */
function place({ open, fail }: Reading, name: string): void {
  const parent = open.at(-1)!;
  if (isList(parent) && name !== "li") fail(`<${name}> directly in a list`);
  if (name === "li" && !isList(parent)) fail("<li> outside a list");
  if (BLOCKS.includes(name) && open.some((n) => PHRASING_ONLY.includes(n.name))) fail(`<${name}> inside <${open.map((n) => n.name).join(" ")}>`);
  if (name === "a" && open.some((n) => n.name === "a")) fail("link inside a link");
}

function start(reading: Reading, name: string, whole: string, from: number): void {
  place(reading, name);
  const node: Node = { name, from, to: from + whole.length, children: [], text: false };
  reading.open.at(-1)!.children.push(node);
  if (!VOIDS.includes(name) && !whole.endsWith("/>")) reading.open.push(node);
}

export function strictParse(source: string): Node {
  const root: Node = { name: "#root", from: 0, to: source.length, children: [], text: false };
  const unit = new RegExp(`<!--[\\s\\S]*?-->|<!doctype html>|<(/?)([a-z][a-z0-9]*)(${ATTRS})>|<|&(?:#\\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);|&|[^<&]+`, "gy");
  let at = 0;
  const reading: Reading = {
    open: [root],
    fail: (why) => {
      throw new Error(`${why} at ${at}: ${JSON.stringify(source.slice(Math.max(0, at - 60), at + 60))}`);
    },
  };
  for (let m = unit.exec(source); m; m = unit.exec(source)) {
    at = m.index;
    const [whole, slash, name] = m;
    if (name === undefined) words(reading, whole);
    else if (slash) close(reading, name, m.index + whole.length);
    else start(reading, name, whole, m.index);
    at = unit.lastIndex;
  }
  if (at !== source.length) reading.fail("unreadable markup");
  if (reading.open.length !== 1) reading.fail(`<${reading.open.at(-1)!.name}> never closed`);
  return root;
}

export function find(node: Node, name: string): Node | undefined {
  if (node.name === name) return node;
  for (const child of node.children) {
    const inner = find(child, name);
    if (inner) return inner;
  }
  return undefined;
}
