// The files a history writes, and one random edit of one of them. Every word an edit puts in
// is new, so each can be traced.
import type { Rng } from './rng.ts';

export const PATHS = [
  'book-a/chapters/c1.html', 'book-a/chapters/c2.html', 'book-b/chapters/c1.html', 'wiki/Harbour.html',
  'library.json', 'book-a/book.json', 'book-b/book.json', 'notes.md',
] as const;

export type Mint = () => string;
/** The file's text after the edit (null: deleted), and what the edit was. */
export interface Edit { name: string; after: string | null }

type Fields = Record<string, unknown>;

const phrase = (rng: Rng, mint: Mint): string => Array.from({ length: 1 + rng.int(3) }, mint).join(' ');
const without = <T>(xs: readonly T[], i: number): T[] => xs.filter((_, at) => at !== i);

/** NEO's blank paragraph, what an empty chapter or page holds. */
const BLANK = '<br>';

/** How a file of blocks (HTML paragraphs, compact as NEO writes them, or text lines) reads and writes. */
function blockCodec(p: string): { read(text: string): string[]; write(blocks: string[]): string } {
  if (p.endsWith('.html')) {
    return {
      read: (text) => [...text.matchAll(/<p>([\s\S]*?)<\/p>/g)].map((m) => m[1]),
      write: (blocks) => (blocks.length ? blocks : [BLANK]).map((b) => `<p>${b}</p>`).join(''),
    };
  }
  return { read: (text) => text.split('\n').filter(Boolean), write: (blocks) => blocks.map((b) => `${b}\n`).join('') };
}

function insert(rng: Rng, blocks: string[], block: string): number {
  const at = rng.int(blocks.length + 1);
  blocks.splice(at, 0, block);
  return at;
}

/** A page can gain a blank paragraph, as a press of Enter leaves one; a text file cannot. */
function editBlocks(rng: Rng, p: string, before: string, mint: Mint): Edit {
  const codec = blockCodec(p);
  const blocks = codec.read(before);
  const blank = p.endsWith('.html') ? 6 : 0;
  const kind = blocks.length === 0 ? 'insert' : rng.weighted({ insert: 32, blank, append: 42, cut: 20 });
  if (kind === 'insert') return { name: `insert paragraph ${insert(rng, blocks, phrase(rng, mint))}`, after: codec.write(blocks) };
  if (kind === 'blank') return { name: `insert blank paragraph ${insert(rng, blocks, BLANK)}`, after: codec.write(blocks) };
  const at = rng.int(blocks.length);
  if (kind === 'cut') return { name: `delete paragraph ${at}`, after: codec.write(without(blocks, at)) };
  blocks[at] = blocks[at] === BLANK ? phrase(rng, mint) : `${blocks[at]} ${phrase(rng, mint)}`;
  return { name: `append to paragraph ${at}`, after: codec.write(blocks) };
}

const KEYS = ['title', 'note', 'blurb'] as const;
const jsonText = (value: Fields) => `${JSON.stringify(value, null, 2)}\n`;

function editFields(rng: Rng, before: string, mint: Mint): Edit {
  const data = JSON.parse(before) as Fields;
  const list = Array.isArray(data.tags) ? data.tags as string[] : [];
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

function create(rng: Rng, p: string, mint: Mint): Edit {
  const after = p.endsWith('.json')
    ? jsonText({ title: phrase(rng, mint), tags: [mint()] })
    : blockCodec(p).write(Array.from({ length: 1 + rng.int(3) }, () => phrase(rng, mint)));
  return { name: 'create', after };
}

export function edit(rng: Rng, p: string, before: string | null, mint: Mint): Edit {
  if (before === null) return create(rng, p, mint);
  if (rng.chance(0.06)) return { name: 'delete file', after: null };
  return p.endsWith('.json') ? editFields(rng, before, mint) : editBlocks(rng, p, before, mint);
}
