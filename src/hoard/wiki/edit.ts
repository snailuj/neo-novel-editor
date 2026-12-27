// A wiki page's HTML with one change made, worked out in the window on a detached copy of
// the page (DOMParser runs no script and loads nothing), so the browser's own parser and
// serialiser, which NEO saves with, shape it. Paragraphs and offsets count as the host
// counts them: every <p> in the page, and each one's textContent. Only the changed
// paragraph's bytes change; the rest of the file is kept as it was, so a page that came
// in from an import keeps its own bytes but for the one paragraph.
import { isHtmlNote } from '../../librarian/html-note.ts';
import { paragraphHtml, replaceInner } from '../html.ts';

export interface Spot { pIdx: number; off: number; len: number }

const P = /<p(?:\s[^>]*)?>[\s\S]*?<\/p>/gi;

// The range of a paragraph's text from off to off + len, as textContent counts it.
function rangeIn(p: Element, off: number, len: number): Range | null {
  const doc = p.ownerDocument;
  const walker = doc.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  let at = 0;
  let started = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const n = node.textContent?.length ?? 0;
    // words replaced start in the node that holds them, so a tag or a break before them stays
    // outside; words added where two nodes meet go to the first
    if (!started && (off < at + n || (!len && off === at + n))) { range.setStart(node, off - at); started = true; }
    if (started && off + len <= at + n) { range.setEnd(node, off + len - at); return range; }
    at += n;
  }
  // an empty paragraph has no text to stand in: the point is its start
  if (!started && off === 0 && len === 0) { range.setStart(p, 0); range.collapse(true); return range; }
  return null;
}

/**
 * The page's HTML with the len units at off in paragraph pIdx made to read text, or null
 * when they do not read expected, the paragraph is not there, or the page's paragraphs
 * cannot be told apart in its bytes.
 */
export function editPage(html: string, at: Spot, expected: string, text: string): string | null {
  const note = isHtmlNote(html);
  const inner = paragraphHtml(html);
  const words = inner[at.pIdx];
  if (words === undefined) return null;
  // a note's block is read on its own; NEO's page whole
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${note ? `<p>${words}</p>` : html}`, 'text/html');
  const ps = doc.body.querySelectorAll('p');
  const p = ps[note ? 0 : at.pIdx];
  // the bytes' paragraphs must be the parsed ones, one for one, to splice one back in
  if (!p || ps.length !== (note ? 1 : inner.length)) return null;
  if (!changeWords(p, at, expected, text)) return null;
  if (note) return replaceInner(html, at.pIdx, p.innerHTML);
  let n = -1;
  return html.replace(P, (whole) => (++n === at.pIdx ? p.outerHTML : whole));
}

// The range's words made to read text; an element the change empties goes.
function putWords(p: Element, range: Range, text: string): void {
  // the elements that held words before, so only those the change empties go
  const held = new Set([...p.querySelectorAll('*')].filter((e) => e.textContent));
  range.deleteContents();
  if (text) range.insertNode(p.ownerDocument.createTextNode(text));
  for (const e of [...p.querySelectorAll('*')].reverse()) {
    if (held.has(e) && !e.textContent && !e.querySelector('br, img')) e.remove();
  }
}

// The len units at off in a parsed paragraph made to read text; false when they do not read expected.
function changeWords(p: Element, at: Spot, expected: string, text: string): boolean {
  const doc = p.ownerDocument;
  const was = p.textContent ?? '';
  // NEO's empty paragraph is a lone <br>, which typing into it takes away
  const placeholder = was === '' && p.childNodes.length === 1 && p.firstChild?.nodeName === 'BR';
  if (was.slice(at.off, at.off + at.len) !== expected) return false;
  const want = was.slice(0, at.off) + text + was.slice(at.off + at.len);
  const range = rangeIn(p, at.off, at.len);
  if (!range) return false;
  putWords(p, range, text);
  if (placeholder && text) p.querySelector('br')?.remove();
  p.normalize();
  // NEO's empty paragraph holds a <br>, so it keeps its height
  if (!p.textContent && !p.querySelector('br')) p.append(doc.createElement('br'));
  return (p.textContent ?? '') === want;
}

// ---- block patches ---------------------------------------------------------------------
// The pane saves what the writer did as a patch of blocks, not of words: a block is a <p>
// with the id citations point at (data-block). Blocks the writer did not touch are kept
// as bytes; one touched keeps its stored opening tag, and so every attribute the pane does
// not show, with the pane's id and aliases put in it; a block the pane made is written from
// the opening tag the pane gives; a block the pane no longer holds is gone. A block that came
// into the page from elsewhere since the pane read it is not one the pane let go, and stays.

export interface NowBlock {
  /** The stored block this one came from (blockKeys), or null for one the pane made. */
  key: string | null;
  /** Its data-block id as the pane holds it; '' for none. */
  id: string;
  /** Its data-alias ids, space-separated; '' for none. */
  alias: string;
  /** For a block the pane made: its opening tag. */
  open: string;
  inner: string;
  touched: boolean;
}

export interface Stored { key: string; start: number; end: number; open: string; inner: string }

const OPEN = /^<p(?:\s[^>]*)?>/i;
const ID = /\sdata-block="([^"]*)"/;
const ALIAS = /\sdata-alias="[^"]*"/;
const escapeAttr = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The page's blocks: each one's key, where it is in the bytes, its opening tag and inner HTML. */
export function readBlocks(html: string): Stored[] {
  const seen = new Map<string, number>();
  return [...html.matchAll(P)].map((m, i) => {
    const open = OPEN.exec(m[0])![0];
    const id = ID.exec(open)?.[1];
    // the first holder of an id owns it; a later one is addressed by its turn, and a block
    // with no id by its place in the page
    let key = `@${i}`;
    if (id !== undefined) {
      const turn = seen.get(id) ?? 0;
      seen.set(id, turn + 1);
      key = turn ? `${id}#${turn}` : id;
    }
    return { key, start: m.index!, end: m.index! + m[0].length, open, inner: m[0].slice(open.length, -4) };
  });
}

/** Each paragraph's key, in order: its data-block id, or a place for one with none. */
export const blockKeys = (html: string): string[] => readBlocks(html).map((b) => b.key);

/** An opening tag with its data-block and data-alias as given; '' leaves an attribute out. */
export function withIds(open: string, id: string, alias: string): string {
  let tag = open;
  if (id) tag = ID.test(tag) ? tag.replace(ID, ` data-block="${escapeAttr(id)}"`) : tag.replace(/>$/, ` data-block="${escapeAttr(id)}">`);
  else tag = tag.replace(ID, '');
  if (!alias) return tag.replace(ALIAS, '');
  const attr = ` data-alias="${escapeAttr(alias)}"`;
  return ALIAS.test(tag) ? tag.replace(ALIAS, attr) : tag.replace(/>$/, `${attr}>`);
}

/** The page's blocks that readFrom does not have, by the key of the block now holds that each follows; null for none. */
function arrivals(stored: readonly Stored[], then: ReadonlyMap<string, Stored>, now: readonly NowBlock[]): Map<string | null, Stored[]> {
  const holds = new Set(now.map((b) => b.key));
  const out = new Map<string | null, Stored[]>();
  let after: string | null = null;
  for (const block of stored) {
    if (holds.has(block.key)) after = block.key;
    else if (!then.has(block.key)) out.set(after, [...(out.get(after) ?? []), block]);
  }
  return out;
}

/** A line made in the pane, by the block of the file that it is by now, if a save has put it there; read otherwise there, as the change to that block which it then is. */
function landed(block: NowBlock, stored: ReadonlyMap<string, Stored>, then: ReadonlyMap<string, Stored>): NowBlock {
  const there = block.key === null && !then.has(block.id) ? stored.get(block.id) : undefined;
  return there ? { ...block, key: there.key, touched: there.inner !== block.inner } : block;
}

/**
 * The page's HTML with the pane's blocks in it, or null when the page's blocks cannot be
 * told apart in its bytes, a stored block the pane touched or removed is not as it was when
 * read from readFrom (another device changed it), or one it holds is not there. A line made in the
 * pane that is in the file already, by a save whose answer never came, is not put in again.
 */
export function patchBlocks(html: string, pane: readonly NowBlock[], readFrom: string = html): string | null {
  const stored = readBlocks(html);
  if (stored.length !== paragraphHtml(html).length) return null;
  // anything between the blocks would have no place in the new order
  for (let i = 1; i < stored.length; i++) if (html.slice(stored[i - 1]!.end, stored[i]!.start) !== '') return null;
  const byKey = new Map(stored.map((b) => [b.key, b]));
  const then = new Map(readBlocks(readFrom).map((b) => [b.key, b]));
  const now = pane.map((b) => landed(b, byKey, then));
  // a place only means the same block while the page is the one the pane read
  const asRead = (at: Stored) => {
    const read = then.get(at.key);
    return !!read && read.inner === at.inner && read.open === at.open && !(at.key.startsWith('@') && html !== readFrom);
  };
  const holds = new Set(now.map((b) => b.key));
  if (stored.some((b) => then.has(b.key) && !holds.has(b.key) && !asRead(b))) return null;
  const came = arrivals(stored, then, now);
  const bytes = (blocks: readonly Stored[] = []) => blocks.map((b) => html.slice(b.start, b.end));
  const out = bytes(came.get(null));
  // those that follow a block wait for what the writer made after it, such as its other half
  let waiting: string[] = [];
  for (const block of now) {
    if (block.key === null) {
      out.push(`${withIds(block.open, block.id, block.alias)}${block.inner || '<br>'}</p>`);
      continue;
    }
    out.push(...waiting);
    waiting = bytes(came.get(block.key));
    const at = byKey.get(block.key);
    if (!at) return null;
    if (!block.touched) { out.push(html.slice(at.start, at.end)); continue; }
    if (!asRead(at)) return null;
    out.push(`${withIds(at.open, block.id, block.alias)}${block.inner || '<br>'}</p>`);
  }
  out.push(...waiting);
  const first = stored[0]?.start ?? html.length;
  const last = stored.at(-1)?.end ?? html.length;
  return html.slice(0, first) + out.join('') + html.slice(last);
}

// ---- ids an edit removed (Join-Keeps-Both-Ids) -----------------------------------------

/** A line as it was before an edit: its ids, whether it held no words, and whether it is still there. */
export interface Was { id: string; alias: readonly string[]; empty: boolean; live: boolean }

/**
 * Where the ids of the lines an edit removed go, by the index of the line before the edit
 * that takes them: the nearest line above still there, or below when none is, as aliases.
 * Words joined into a line that was empty bring their own id, and the empty line's id
 * becomes an alias. Only ids in onDisk are kept as aliases: one never saved was never cited.
 */
export function joinedIds(before: readonly Was[], onDisk: ReadonlySet<string>): Map<number, { id: string; alias: string[] }> {
  const out = new Map<number, { id: string; alias: string[] }>();
  const add = (into: { id: string; alias: string[] }, id: string) => {
    if (id && id !== into.id && onDisk.has(id) && !into.alias.includes(id)) into.alias.push(id);
  };
  before.forEach((line, i) => {
    if (line.live) return;
    let to = -1;
    for (let j = i - 1; j >= 0 && to === -1; j--) if (before[j]!.live) to = j;
    for (let j = i + 1; j < before.length && to === -1; j++) if (before[j]!.live) to = j;
    if (to === -1) return;
    const into = out.get(to) ?? { id: before[to]!.id, alias: [...before[to]!.alias] };
    out.set(to, into);
    if (before[to]!.empty && !line.empty && into.id === before[to]!.id && line.id) {
      const own = into.id;
      into.id = line.id;
      into.alias = into.alias.filter((a) => a !== line.id);
      for (const a of line.alias) add(into, a);
      add(into, own);
      return;
    }
    add(into, line.id);
    for (const a of line.alias) add(into, a);
  });
  return out;
}
