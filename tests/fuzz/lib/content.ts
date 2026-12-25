// The files a history writes, and one random edit of one of them. Every word an edit puts in
// is new, so each can be traced; a copied block alone makes its words stand twice.
import { wordsIn } from './oracle.ts';
import type { Rng } from './rng.ts';

export const PATHS = [
  'book-a/chapters/c1.html', 'book-a/chapters/c2.html', 'book-b/chapters/c1.html', 'wiki/Harbour.html',
  'library.json', 'book-a/book.json', 'book-b/book.json', 'notes.md',
] as const;

export type Mint = () => string;
/** The file's text after the edit (null: deleted), and what the edit was. */
export interface Edit {
  name: string; after: string | null;
  /** A chapter put back: its words are owed again, whether or not its file had gone. */
  back?: true;
  /** A writer typed it as it came: some of its words may be a footnote's. */
  typed?: true;
}
/** What a clash does to the unit both devices edit. */
export type ClashHow = 'append' | 'delete';

type Fields = Record<string, unknown>;

const phrase = (rng: Rng, mint: Mint): string => Array.from({ length: 1 + rng.int(3) }, mint).join(' ');
const without = <T>(xs: readonly T[], i: number): T[] => xs.filter((_, at) => at !== i);

/** NEO's blank paragraph, what an empty chapter or page holds. */
const BLANK = '<br>';
/** A scene break: the one paragraph a page holds many of, word for word the same. */
export const BREAK = '***';

/**
 * One top-level block. NEO writes paragraphs; a contenteditable page and a paste also leave
 * headings, lists, divs and bare text between blocks. `line` is a line of a text file.
 */
type Kind = 'p' | 'h2' | 'div' | 'ul' | 'ol' | 'text' | 'line';
/** A list holds one item per <li>; every other block holds one. */
interface Block { kind: Kind; items: string[] }

const PAGE_KINDS = { p: 62, h2: 9, div: 9, ul: 7, ol: 5, text: 8 };
const isList = (kind: Kind) => kind === 'ul' || kind === 'ol';
const BLOCKS = /<(p|h2|div)>([\s\S]*?)<\/\1>|<(ul|ol)>([\s\S]*?)<\/\3>|([^<]+)/g;

function readPage(text: string): Block[] {
  return [...text.matchAll(BLOCKS)].map((m): Block => {
    if (m[1]) return { kind: m[1] as Kind, items: [m[2]] };
    if (m[3]) return { kind: m[3] as Kind, items: [...m[4].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((li) => li[1]) };
    return { kind: 'text', items: [m[5]] };
  });
}

function blockHtml({ kind, items }: Block): string {
  if (kind === 'text') return items[0];
  if (isList(kind)) return `<${kind}>${items.map((i) => `<li>${i}</li>`).join('')}</${kind}>`;
  return `<${kind}>${items[0]}</${kind}>`;
}

/** Two runs of loose text side by side are one run, kept a space apart so no words fuse. */
function writePage(blocks: Block[]): string {
  if (!blocks.length) return `<p>${BLANK}</p>`;
  return blocks.map((b, i) => (b.kind === 'text' && blocks[i - 1]?.kind === 'text' ? ' ' : '') + blockHtml(b)).join('');
}

interface Codec { read(text: string): Block[]; write(blocks: Block[]): string }

/** How a file of blocks (an HTML page, or the lines of a text file) reads and writes. */
function blockCodec(p: string): Codec {
  if (p.endsWith('.html')) return { read: readPage, write: writePage };
  return {
    read: (text) => text.split('\n').filter(Boolean).map((line) => ({ kind: 'line', items: [line] })),
    write: (blocks) => blocks.map((b) => `${b.items[0]}\n`).join(''),
  };
}

const isBook = (p: string) => p.endsWith('/book.json');

/** A JSON file that a line merge broke is edited by line, as any text is. */
function isJson(p: string, text: string): boolean {
  if (!p.endsWith('.json')) return false;
  try { JSON.parse(text); return true; } catch { return false; }
}

const grown = (rng: Rng, item: string, mint: Mint) => (item === BLANK ? phrase(rng, mint) : `${item} ${phrase(rng, mint)}`);

function newBlock(rng: Rng, p: string, mint: Mint): Block {
  const kind = p.endsWith('.html') ? rng.weighted(PAGE_KINDS) : 'line';
  const items = Array.from({ length: isList(kind) ? 1 + rng.int(3) : 1 }, () => phrase(rng, mint));
  return { kind, items };
}

/** `block 2` or `li 1 of ul block 2`, so a step list says what kind of block was touched. */
const unitName = (b: Block, i: number, item: number) => (isList(b.kind) ? `li ${item} of ${b.kind} block ${i}` : `${b.kind} block ${i}`);

/** Deletes one item; a list left empty goes with it. */
function cut(blocks: Block[], i: number, item: number): void {
  blocks[i].items.splice(item, 1);
  if (!blocks[i].items.length) blocks.splice(i, 1);
}

interface Spot { block: number; item: number }
const spots = (blocks: Block[]): Spot[] => blocks.flatMap((b, block) => b.items.map((_, item) => ({ block, item })));

function changeUnit(rng: Rng, blocks: Block[], { block, item }: Spot, how: ClashHow, mint: Mint): string {
  const name = unitName(blocks[block], block, item);
  if (how === 'delete') { cut(blocks, block, item); return `delete ${name}`; }
  blocks[block].items[item] = grown(rng, blocks[block].items[item], mint);
  return `append to ${name}`;
}

function addBlock(rng: Rng, p: string, blocks: Block[], block: Block): string {
  const at = rng.int(blocks.length + 1);
  blocks.splice(at, 0, block);
  const blank = block.items[0] === BLANK;
  if (blank) return `insert blank paragraph ${at}`;
  if (block.items[0] === BREAK) return `insert scene break ${at}`;
  return p.endsWith('.html') ? `insert ${block.kind} block ${at}` : `insert line block ${at}`;
}

function addItem(rng: Rng, blocks: Block[], mint: Mint): string | null {
  const lists = blocks.flatMap((b, i) => (isList(b.kind) ? [i] : []));
  if (!lists.length) return null;
  const at = rng.pick(lists);
  const item = rng.int(blocks[at].items.length + 1);
  blocks[at].items.splice(item, 0, phrase(rng, mint));
  return `insert li ${item} in ${blocks[at].kind} block ${at}`;
}

/** What a shift does with whole blocks: moves one, swaps two, or copies one to another place. */
export type Shift = 'move' | 'swap' | 'copy';
/** `moved`: the words of each block that was moved or copied. */
export interface Shifted { name: string; moved: string[][] }

const wordsOf = (b: Block) => wordsIn(blockHtml(b));
/** Where the blocks that hold words are: a blank one moved about would leave no trace. */
const wordy = (blocks: Block[]) => blocks.flatMap((b, i) => (wordsOf(b).length ? [i] : []));

/** Changes `blocks` in place, among those holding a word of `among` when given; null when there are too few blocks with words. */
function shiftBlocks(rng: Rng, blocks: Block[], how: Shift, among?: ReadonlySet<string>): Shifted | null {
  const at = wordy(blocks).filter((i) => !among || wordsOf(blocks[i]).some((w) => among.has(w)));
  if (at.length < (how === 'copy' ? 1 : 2)) return null;
  const from = rng.pick(at);
  const name = `${how} ${blocks[from].kind} block ${from}`;
  const moved = [wordsOf(blocks[from])];
  if (how === 'copy') {
    const to = among ? rng.pick(at) : rng.int(blocks.length + 1);
    blocks.splice(to, 0, structuredClone(blocks[from]));
    return { name: `${name} to ${to}`, moved };
  }
  // the other block has words too, so the order of words changes
  const to = rng.pick(at.filter((i) => i !== from));
  if (how === 'swap') {
    moved.push(wordsOf(blocks[to]));
    [blocks[from], blocks[to]] = [blocks[to], blocks[from]];
    return { name: `${name} with ${to}`, moved };
  }
  blocks.splice(to, 0, ...blocks.splice(from, 1));
  return { name: `${name} to ${to}`, moved };
}

export function shift(rng: Rng, p: string, before: string, how: Shift, among?: ReadonlySet<string>): (Edit & Shifted) | null {
  const codec = blockCodec(p);
  const blocks = codec.read(before);
  const made = shiftBlocks(rng, blocks, how, among);
  return made && { ...made, after: codec.write(blocks) };
}

/** Adds paragraphs until `n` blocks hold words; with `only`, until `n` of that kind do. */
export function withBlocks(rng: Rng, p: string, before: string, n: number, mint: Mint, only?: Kind): Edit {
  const codec = blockCodec(p);
  const blocks = codec.read(before);
  const kind = p.endsWith('.html') ? 'p' : 'line';
  let added = 0;
  while (wordy(blocks).filter((i) => !only || blocks[i].kind === only).length < n) {
    blocks.splice(rng.int(blocks.length + 1), 0, { kind, items: [phrase(rng, mint)] });
    added += 1;
  }
  return { name: `add ${added} paragraphs`, after: codec.write(blocks) };
}

/** A page can gain a blank paragraph, as a press of Enter leaves one, or a scene break; a text file cannot. */
function editBlocks(rng: Rng, p: string, before: string, mint: Mint): Edit {
  const codec = blockCodec(p);
  const blocks = codec.read(before);
  const blank = p.endsWith('.html') ? 6 : 0;
  const kind = blocks.length === 0 ? 'insert' : rng.weighted({ insert: 30, blank, item: 6, append: 42, cut: 20, move: 6, swap: 4, copy: 4 });
  if (kind === 'move' || kind === 'swap' || kind === 'copy') {
    // too few blocks to shift: a block is added instead
    const made = shiftBlocks(rng, blocks, kind) ?? { name: addBlock(rng, p, blocks, newBlock(rng, p, mint)) };
    return { name: made.name, after: codec.write(blocks) };
  }
  if (kind === 'blank') return { name: addBlock(rng, p, blocks, { kind: 'p', items: [rng.chance(0.5) ? BLANK : BREAK] }), after: codec.write(blocks) };
  if (kind === 'item') {
    const name = addItem(rng, blocks, mint);
    if (name) return { name, after: codec.write(blocks) };
  }
  if (kind === 'insert' || kind === 'item') return { name: addBlock(rng, p, blocks, newBlock(rng, p, mint)), after: codec.write(blocks) };
  const name = changeUnit(rng, blocks, rng.pick(spots(blocks)), kind === 'cut' ? 'delete' : 'append', mint);
  return { name, after: codec.write(blocks) };
}

/** A page cut in two where a writer would start a chapter, each half with words; null when no place would do. */
export function halves(rng: Rng, text: string): [string, string] | null {
  const blocks = readPage(text);
  const at = wordy(blocks);
  if (at.length < 2) return null;
  const cut = 1 + at[rng.int(at.length - 1)];
  return [writePage(blocks.slice(0, cut)), writePage(blocks.slice(cut))];
}

const KEYS = ['title', 'note', 'blurb'] as const;
export const jsonText = (value: Fields) => `${JSON.stringify(value, null, 2)}\n`;
const listOf = (data: Fields): string[] => (Array.isArray(data.tags) ? data.tags as string[] : []);

function editFields(rng: Rng, before: string, mint: Mint): Edit {
  const data = JSON.parse(before) as Fields;
  const list = listOf(data);
  const present = KEYS.filter((k) => k in data);
  const kind = rng.weighted({ set: 45, unset: 15, add: 30, drop: 10 });
  if (kind === 'add') {
    const at = rng.int(list.length + 1);
    data.tags = [...list.slice(0, at), mint(), ...list.slice(at)];
    return { name: `add list item ${at}`, after: jsonText(data) };
  }
  if (kind === 'drop' && list.length > 0) {
    const at = rng.int(list.length);
    data.tags = without(list, at);
    return { name: `remove list item ${at}`, after: jsonText(data) };
  }
  if (kind === 'unset' && present.length > 0) {
    const key = rng.pick(present);
    delete data[key];
    return { name: `delete key ${key}`, after: jsonText(data) };
  }
  const key = rng.pick(KEYS);
  data[key] = phrase(rng, mint);
  return { name: `set key ${key}`, after: jsonText(data) };
}

const fieldUnits = (data: Fields) => [...KEYS.filter((k) => k in data), ...('tags' in data ? ['tags' as const] : [])];

function editField(rng: Rng, before: string, at: number, how: ClashHow, mint: Mint): Edit {
  const data = JSON.parse(before) as Fields;
  const key = fieldUnits(data)[at] ?? 'title';
  if (how === 'delete') {
    delete data[key];
    return { name: `delete key ${key}`, after: jsonText(data) };
  }
  if (key === 'tags') data.tags = [...listOf(data), mint()];
  else data[key] = key in data ? `${String(data[key])} ${phrase(rng, mint)}` : phrase(rng, mint);
  return { name: `append to key ${key}`, after: jsonText(data) };
}

/** How many units of a file two devices can clash over: items of blocks, lines, or keys. */
export function unitCount(p: string, text: string): number {
  return isJson(p, text) ? fieldUnits(JSON.parse(text) as Fields).length : spots(blockCodec(p).read(text)).length;
}

/** Appends to or deletes unit `at`, counted as `unitCount` counts; a file with none gains one. */
export function editUnit(rng: Rng, p: string, before: string, at: number, how: ClashHow, mint: Mint): Edit {
  if (isJson(p, before)) return editField(rng, before, at, how, mint);
  const codec = blockCodec(p);
  const blocks = codec.read(before);
  const spot = spots(blocks)[at];
  const name = spot ? changeUnit(rng, blocks, spot, how, mint) : addBlock(rng, p, blocks, newBlock(rng, p, mint));
  return { name, after: codec.write(blocks) };
}

function create(rng: Rng, p: string, mint: Mint): Edit {
  const after = p.endsWith('.json')
    ? jsonText({ title: phrase(rng, mint), tags: [mint()] })
    : blockCodec(p).write(Array.from({ length: 2 + rng.int(3) }, () => newBlock(rng, p, mint)));
  return { name: 'create', after };
}

export function edit(rng: Rng, p: string, before: string | null, mint: Mint): Edit {
  if (before === null) return create(rng, p, mint);
  // a book goes by its folder, never by its book.json alone
  if (!isBook(p) && rng.chance(0.06)) return { name: 'delete file', after: null };
  return isJson(p, before) ? editFields(rng, before, mint) : { ...editBlocks(rng, p, before, mint), typed: true };
}

/** The words of each block that holds any, in the order the file has them. */
export const wordBlocks = (p: string, text: string): string[][] => blockCodec(p).read(text).map(wordsOf).filter((w) => w.length);

/** Which unit, counted as `unitCount` counts them, holds `word`; -1 when none does. */
export function unitHolding(p: string, text: string, word: string): number {
  const blocks = blockCodec(p).read(text);
  return spots(blocks).findIndex(({ block, item }) => wordsIn(blocks[block].items[item]).includes(word));
}

/** The units, counted as `unitCount` counts them, that are paragraphs with words. */
export function paragraphUnits(p: string, text: string): number[] {
  const blocks = blockCodec(p).read(text);
  return spots(blocks).flatMap(({ block, item }, i) => (blocks[block].kind === 'p' && wordsIn(blocks[block].items[item]).length ? [i] : []));
}

/** A new paragraph, list item or tag just before (`side` 0) or after the one holding `word`, or at the end. */
export function insertBeside(p: string, before: string, word: string, side: 0 | 1, mint: Mint): Edit {
  const made = mint();
  if (isJson(p, before)) {
    const data = JSON.parse(before) as Fields;
    const list = listOf(data);
    const found = list.findIndex((tag) => wordsIn(tag).includes(word));
    const at = found < 0 ? list.length : found + side;
    data.tags = [...list.slice(0, at), made, ...list.slice(at)];
    return { name: `insert list item ${at}`, after: jsonText(data) };
  }
  const codec = blockCodec(p);
  const blocks = codec.read(before);
  const spot = spots(blocks).find(({ block, item }) => wordsIn(blocks[block].items[item]).includes(word));
  if (spot && isList(blocks[spot.block].kind)) {
    blocks[spot.block].items.splice(spot.item + side, 0, made);
    return { name: `insert li ${spot.item + side} of block ${spot.block}`, after: codec.write(blocks) };
  }
  const at = spot ? spot.block + side : blocks.length;
  blocks.splice(at, 0, { kind: p.endsWith('.html') ? 'p' : 'line', items: [made] });
  return { name: `insert block ${at}`, after: codec.write(blocks) };
}
