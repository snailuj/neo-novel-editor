// Where the letters of an ordinary HTML note's paragraphs are in its file, and back. Comments
// are placed by the letters a reader sees (anchor.ts), and the note's editor works on the
// file's own text, tags and entities included. Pure, but for readText.
import { noteBlocks, textOf, type NoteBlock } from '../../librarian/html-note.ts';
import type { ReadText } from '../../librarian/typed-marks.ts';
import type { Spot } from '../wiki/edit.ts';

/** A fragment's text as the window reads it. Nothing in it runs or loads. */
export function readText(html: string): string {
  if (!/[<&]/.test(html)) return html;
  const inert = document.createElement('template');
  inert.innerHTML = html;
  return inert.content.textContent ?? '';
}

export interface Span { from: number; to: number }

/** A fragment's letters as a page shows them: a line end is one, however the file writes it. */
export const lettersOf = (html: string, read: ReadText = textOf) => read(html).replace(/\r\n?/g, '\n');

// a long note is asked about several times for each change
let known: { html: string; read: ReadText; blocks: NoteBlock[]; texts: string[] } | null = null;
function paragraphs(html: string, read: ReadText) {
  if (known?.html !== html || known.read !== read) {
    const blocks = noteBlocks(html);
    known = { html, read, blocks, texts: blocks.map((b) => lettersOf(b.inner, read)) };
  }
  return known;
}

/** The text of each of the note's paragraphs, in order. */
export const noteTexts = (html: string, read: ReadText = textOf): string[] => paragraphs(html, read).texts;

// a tag, an entity, a line end, or a run of letters that are one byte each
const PIECE = /<(?:[^>"']|"[^"]*"|'[^']*')*>|<[^>]*>|&(?:#\w+|\w+);?|\r\n|[^<&\r]+|[\s\S]/g;

/** Where in a fragment its letter `off` starts, past any tag; or with `end`, where the letter before it ends. */
export function byteAt(html: string, off: number, end: boolean, read: ReadText): number {
  let seen = 0;
  for (const m of html.matchAll(PIECE)) {
    const n = m[0].length > 1 && m[0][0] === '<' ? 0 : lettersOf(m[0], read).length;
    if (end ? seen + n >= off : seen + n > off) return m.index + (n === m[0].length ? off - seen : off > seen ? m[0].length : 0);
    seen += n;
  }
  return html.length;
}

/** The bytes of a stretch of a paragraph's letters, or null when the note has no such letters. */
export function spanOf(html: string, { pIdx, off, len }: Spot, read: ReadText = textOf): Span | null {
  const { blocks, texts } = paragraphs(html, read);
  const block = blocks[pIdx];
  if (!block || off + len > texts[pIdx]!.length) return null;
  const to = block.start + byteAt(block.inner, off + len, true, read);
  return { from: len ? block.start + byteAt(block.inner, off, false, read) : to, to };
}

/** The letters that bytes of the note hold: in one paragraph, or why they are not ('several' paragraphs, or 'none'). */
export function spotAt(html: string, from: number, to: number, read: ReadText = textOf): Spot | 'several' | 'none' {
  const { blocks } = paragraphs(html, read);
  const pIdx = blocks.findLastIndex((b) => b.start <= from);
  const block = blocks[pIdx];
  if (!block) return 'none';
  if (blocks[pIdx + 1] && blocks[pIdx + 1]!.start < to) return 'several';
  const letters = (a: number, b: number) => lettersOf(html.slice(block.start + a, block.start + b), read).length;
  const [a, b] = [from, to].map((at) => Math.min(at, block.end) - block.start) as [number, number];
  return { pIdx, off: letters(0, a), len: letters(a, b) };
}
