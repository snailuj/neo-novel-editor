// Where the letters of an ordinary HTML note's paragraphs are in its file, and back. Comments
// are placed by the letters a reader sees (anchor.ts), and the note's editor works on the
// file's own text, tags and entities included. Pure, but for readText.
import { noteBlocks, textOf, unitsOf, type NoteBlock } from '../../librarian/html-note.ts';
import { parseCell } from '../../note-editor/model.ts';
import { WIKI } from '../../note-editor/wiki.ts';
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

/**
 * How many letters come before a byte of some source, as it is drawn where no editor is. A table's
 * cell (`inCell`) has the links typed as [[Name]] in it drawn by their words, without the brackets.
 */
export function lettersBefore(source: string, byte: number, inCell: boolean, read: ReadText = readText): number {
  const links = inCell && source.includes(WIKI) ? parseCell(source).elements.filter((e) => e.tag === WIKI) : [];
  const drawn: string[] = [];
  let at = 0;
  for (const { from, openTo, closeFrom, to } of links) {
    drawn.push(source.slice(at, Math.min(from, byte)), source.slice(openTo, Math.min(closeFrom, byte)));
    at = to;
  }
  return lettersOf([...drawn, source.slice(at, byte)].join(''), read).length;
}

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

/** Where in a fragment its letter `off` starts, past any tag; or with `end`, where the letter before it ends. */
export function byteAt(html: string, off: number, end: boolean, read: ReadText): number {
  const units = unitsOf(html, (piece) => lettersOf(piece, read));
  return (end ? off ? units.end[off - 1] : 0 : units.start[off]) ?? html.length;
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
