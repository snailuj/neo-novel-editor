// Footnotes, kept on their markers as the app keeps them. In a random history some of the words a
// writer puts in a chapter are a footnote's: a new one, or more words in one that is there. The
// ledger reads a page's bytes, so a word on a marker counts as any other.
import { wordsIn } from './oracle.ts';
import type { Rng } from './rng.ts';

/** How often a writer's new words go in a footnote. */
const HOW_OFTEN = 0.15;
const PARAGRAPH = /<p>([\s\S]*?)<\/p>/g;
const MARKER = /(<span class="fn" contenteditable="false" data-note=")([^"]*)(">\u200b<\/span>)/;
const ANY_MARKER = new RegExp(MARKER, 'g');

/** app/footnotes.js footnoteMark, as the page is saved. */
export const footnoteMark = (note: string): string => `<span class="fn" contenteditable="false" data-note="${note}">\u200b</span>`;
export const markersIn = (html: string): number => [...html.matchAll(ANY_MARKER)].length;
export const noteWords = (html: string): string[] => [...html.matchAll(ANY_MARKER)].flatMap(([, , note]) => wordsIn(note));
const textWords = (html: string): string[] => wordsIn(html.replace(ANY_MARKER, ' '));

/** The words a footnote takes on in a paragraph's text: ones that are new, and in no footnote yet. A scene break takes none (app/footnotes.js insertFootnote). */
function candidates(before: string, after: string): string[] {
  const had = new Set(wordsIn(before));
  return [...after.matchAll(PARAGRAPH)].filter(([, inner]) => !inner.includes('***')).flatMap(([, inner]) => textWords(inner)).filter((x) => !had.has(x));
}

/** The word goes to the end of a footnote that is there already, and leaves its paragraph, which goes too when it held nothing else (app/footnotes.js openFootnote, on input); null when there is no footnote. */
export function wordedAnew(before: string, after: string, word: string): string | null {
  if (!MARKER.test(before)) return null;
  const without = after.replace(new RegExp(` ?${word}`), '').replace('<p></p>', '');
  if (!MARKER.test(without)) return null;
  return without.replace(MARKER, (_, open: string, note: string, close: string) => `${open}${`${note} ${word}`.trim()}${close}`);
}

/** The word is a new footnote at the end of the last paragraph. */
export function withNewNote(page: string, word: string): string {
  const at = page.lastIndexOf('</p>');
  return at < 0 ? `${page}<p>${footnoteMark(word)}</p>` : `${page.slice(0, at)}${footnoteMark(word)}${page.slice(at)}`;
}

export interface Noted { html: string; word: string; how: 'new' | 'worded anew' }
/** `after` with one of the words it has beyond `before` in a footnote instead; null when none is drawn, or no word will do. */
export function noted(rng: Rng, before: string, after: string): Noted | null {
  if (!rng.chance(HOW_OFTEN)) return null;
  const words = candidates(before, after);
  if (!words.length) return null;
  const word = rng.pick(words);
  const anew = rng.chance(0.5) ? wordedAnew(before, after, word) : null;
  return anew === null ? { html: after.replace(word, footnoteMark(word)), word, how: 'new' } : { html: anew, word, how: 'worded anew' };
}

/** What a page that has not shown `disk` misses of its footnotes: a new one, or new words in one it has. Null when it misses neither. */
export function missesNotes(page: string, disk: string): Noted['how'] | null {
  const shown = new Set(wordsIn(page));
  if (!noteWords(disk).some((x) => !shown.has(x))) return null;
  return markersIn(disk) > markersIn(page) ? 'new' : 'worded anew';
}
