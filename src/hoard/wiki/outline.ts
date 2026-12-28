// The outline of the note on the page: its headings, in order, by the words a reader sees.
// An ordinary HTML note is read from its editor, as the writer has it now; one of NEO's own
// pages from its lines. The panel beside the note draws it (note-panel.ts). Pure, but for
// the words, which are read as the window reads them.
//
// What is a heading here:
// - one that is there to be read: an empty one is left out, and so is the first heading that
//   only says the page's title again, which the page does not show either (note-signs.ts);
// - one in a block that is drawn whole, such as a <div>. It has no line of its own there, so
//   it is told by which of the block's headings it is;
// - not one in a table's cell, which parts the words of a cell and nothing of the note.
// The raw HTML of a note has the outline that its page has.
import type { EditorState } from '@codemirror/state';
import { noteBlocks } from '../../librarian/html-note.ts';
import { typedMarks } from '../../librarian/typed-marks.ts';
import { parseCell, parseModel, type Elem, type Model } from '../../note-editor/model.ts';
import { modelField, readable } from '../../note-editor/state.ts';
import { WIKI } from '../../note-editor/wiki.ts';
import { titleHeading } from '../marks/note-signs.ts';
import { readText } from '../marks/note-places.ts';

export interface Heading {
  /** How many levels it is under the highest that the note has. */
  depth: number;
  words: string;
  /** Where its words start in the note's file. */
  at: number;
  /** Which it is of the headings in a block that is drawn whole; -1 for one on a line of its own. */
  nth: number;
  /** Its line, on one of NEO's own pages. */
  line?: HTMLElement;
}
type Found = Omit<Heading, 'depth'> & { level: number };

const HEADING = /^h[1-6]$/;
const tidy = (text: string) => text.replace(/\s+/g, ' ').trim();

/** What a heading's HTML holds that the outline does not say: a suggestion's signs, and what it would put in place of the words that stand; and the brackets of a typed link. */
function unsaid(inner: string): (readonly [from: number, to: number])[] {
  const marks = typedMarks(inner).flatMap(({ start, end, was, now }) => {
    const [from, to] = was ?? now ?? [end, end];
    return [[start, from], [to, end]] as const;
  });
  const links = inner.includes(WIKI) ? parseCell(inner).elements.filter(({ tag }) => tag === WIKI) : [];
  return [...marks, ...links.flatMap(({ from, openTo, closeFrom, to }) => [[from, openTo], [closeFrom, to]] as const)].sort((a, b) => a[0] - b[0]);
}

function wordsOf(inner: string): string {
  if (!/[<&{[]/.test(inner)) return tidy(inner);
  let [said, at] = ['', 0];
  for (const [from, to] of unsaid(inner)) {
    said += inner.slice(at, Math.max(at, from));
    at = Math.max(at, to);
  }
  return tidy(readText((said + inner.slice(at)).replace(/<br\b[^>]*>/gi, ' ')));
}

/** The headings of a block that is drawn whole. */
const inBlock = (source: string, { from, to }: Elem): Found[] => noteBlocks(source.slice(from, to))
  .filter(({ kind, row }) => HEADING.test(kind) && row < 0)
  .map(({ kind, start, inner }) => ({ level: Number(kind[1]), words: wordsOf(inner), at: from + start, nth: 0 }))
  .filter(({ words }) => words)
  .map((found, nth) => ({ ...found, nth }));

function foundIn({ source, elements }: Model, from: number): Found[] {
  return elements.flatMap((elem): Found[] => {
    if (elem.role === 'block') return elem.tag === 'table' || elem.tag === 'hr' ? [] : inBlock(source, elem);
    if (!HEADING.test(elem.tag) || elem.from < from) return [];
    const words = wordsOf(source.slice(elem.openTo, elem.closeFrom));
    return words ? [{ level: Number(elem.tag[1]), words, at: elem.openTo, nth: -1 }] : [];
  });
}

function nested(found: readonly Found[]): Heading[] {
  const top = Math.min(...found.map(({ level }) => level));
  return found.map(({ level, ...heading }) => ({ depth: level - top, ...heading }));
}

/** The outline of a note in its editor. In the raw HTML the whole note is read for it. */
export function outlineOf(state: EditorState): Heading[] {
  const model = state.field(modelField, false) ?? parseModel(readable(state));
  return nested(foundIn(model, titleHeading(state, model)));
}

/** The outline of one of NEO's own pages, from its lines. */
export function headingsIn(body: HTMLElement): Heading[] {
  const found = [...body.querySelectorAll<HTMLElement>('p[class*="wiki-h"]')].flatMap((line): Found[] => {
    const level = /\bwiki-h([1-6])\b/.exec(line.className)?.[1];
    const words = tidy(line.textContent ?? '');
    return level && words ? [{ level: Number(level), words, at: 0, nth: -1, line }] : [];
  });
  return nested(found);
}

/** The last of `count` headings, in order down the page, whose top is at or above `line`; -1 when none is. */
export function headingAt(count: number, topOf: (i: number) => number, line: number): number {
  let [from, to] = [0, count];
  while (from < to) {
    const mid = (from + to) >> 1;
    if (topOf(mid) <= line) from = mid + 1;
    else to = mid;
  }
  return from - 1;
}
