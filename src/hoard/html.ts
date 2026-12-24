// A page's or chapter's paragraphs. An ordinary HTML note is read by its blocks
// (librarian/html-note.ts); the rest of this is about NEO's own files.
//
// A chapter file's paragraphs as the window reads them. The window counts every <p> in
// a chapter, in order, and a place's offsets count each one's textContent, so this reads
// the file the same way: tags dropped, entities read. NEO writes its chapters through
// the page's own serialiser, which escapes only &, <, > and the no-break space, so the
// short list of named entities is all a chapter holds; any other stays as written.

import { escapeHtml, isHtmlNote, linkedText, noteBlocks, replaceBlock, textOf } from '../librarian/html-note.ts';

export { textOf };

const P = /<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/gi;

/** A paragraph's inner HTML and where it sits in the file. */
export interface Piece {
  start: number;
  end: number;
  inner: string;
}

/** The text of a paragraph's HTML for comparing two letter for letter: a line break in it counts, and a no-break space is a space. */
export const letters = (html: string): string => textOf(html.replace(/<br\b[^>]*>/gi, '\n')).replace(/\u200b/g, '').replace(/\u00a0/g, ' ');

const NOTE = /<span\b(?=(?:[^>"]|"[^"]*")*\sclass="(?:[^"]*\s)?fn(?:\s[^"]*)?")(?:[^>"]|"[^"]*")*?\sdata-note="([^"]*)"(?:[^>"]|"[^"]*")*>/gi;

/** Those letters with each footnote's own words where its number stands, which the paragraph's text does not have. */
export const lettersAndNotes = (html: string): string => letters(html.replace(NOTE, (tag, note: string) => `${tag} [note: ${escapeHtml(textOf(note.replace(/</g, '&lt;')))}]`));

/** Each paragraph of the file, in order: every <p> of NEO's own, every block of a note. */
export function pieces(html: string): Piece[] {
  if (isHtmlNote(html)) return noteBlocks(html);
  return [...html.matchAll(P)].map((m) => {
    const start = m.index + m[0].indexOf('>') + 1;
    return { start, end: start + m[1]!.length, inner: m[1]! };
  });
}

/** Each paragraph's inner HTML, in order. */
export function paragraphHtml(html: string): string[] {
  return pieces(html).map((p) => p.inner);
}

/** Each paragraph's text, in order. */
export function paragraphTexts(html: string): string[] {
  return paragraphHtml(html).map(textOf);
}

/** Each paragraph's text as the librarian reads it: a note's links to other notes as [[links]], as NEO's pages write them. */
export function linkedTexts(html: string): string[] {
  return isHtmlNote(html) ? noteBlocks(html).map((b) => linkedText(b.inner)) : paragraphTexts(html);
}

/** The file with paragraph pIdx's inner HTML replaced; every other byte stays. */
export function replaceInner(html: string, pIdx: number, inner: string): string {
  const piece = pieces(html)[pIdx];
  return piece ? replaceBlock(html, piece, inner) : html;
}
