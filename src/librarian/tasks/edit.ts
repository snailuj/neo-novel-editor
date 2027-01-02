// The writes the task commands make to one note's text: a line added, ticked or given a new
// tail, and an item's lines taken out or put in. Each touches only the lines it must, and
// every other byte stays as it was. Text in, text out. Pure.
import { escapeHtml } from '../html-note.ts';
import { type Item, type List, type Section, type Tail, attrSpans, lineEnd, lineStart, tailText } from './parse.ts';

const splice = (text: string, at: number, end: number, insert: string): string => text.slice(0, at) + insert + text.slice(end);

export const eolOf = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');

const codeOf = (tail: Tail): string => escapeHtml(tailText(tail));

/** A new open task, as its line is written. */
export const newItemLine = (words: string, tail: Tail): string =>
  `<li><input type="checkbox"> ${escapeHtml(words)} <code>${codeOf(tail)}</code></li>`;

/**
 * Where a tail goes behind the words that run from `from` to `to`: inside the last paragraph
 * of an item that opens with one, as the note editor and the commit gate read it, else behind
 * all of them.
 */
function tailAt(text: string, from: number, to: number): number {
  const trimmed = (end: number) => end - /\s*$/.exec(text.slice(from, end))![0].length;
  const at = trimmed(to);
  const own = text.slice(from, at);
  const shut = /^\s*<p\b/i.test(own) ? /<\/p\s*>$/i.exec(own) : null;
  return shut ? trimmed(from + shut.index) : at;
}

/** The text with the item's tail written: over the one it has, or behind its words. */
function withTail(text: string, item: Item, tail: Tail): string {
  if (item.code) return splice(text, item.code.at, item.code.end, codeOf(tail));
  const at = tailAt(text, item.openEnd, item.ownEnd);
  return splice(text, at, at, ` <code>${codeOf(tail)}</code>`);
}

/** The text with the item's box ticked or not; only the `checked` of its tag changes. */
function withTick(text: string, item: Item, ticked: boolean): string {
  const box = item.box!;
  if (ticked === item.ticked) return text;
  if (ticked) {
    // behind the last attribute, so that unticking gives the tag back as it was
    const closer = text[box.end - 2] === '/' ? 2 : 1;
    const at = box.end - closer - (/\s*$/.exec(text.slice(box.at, box.end - closer))![0].length);
    return splice(text, at, at, ' checked');
  }
  const attrs = box.at + '<input'.length;
  return attrSpans(box.attrs).filter((a) => a.name === 'checked').reduceRight((out, a) => splice(out, attrs + a.at, attrs + a.end, ''), text);
}

export interface Change { tail?: Tail; ticked?: boolean }

/** The text with each item changed. */
export function rewrite(text: string, changes: readonly (readonly [Item, Change])[]): string {
  // from the end of the file, so that the places still to be written stay where they were
  return changes.toSorted(([a], [b]) => b.at - a.at).reduce((out, [item, { tail, ticked }]) => {
    const tailed = tail ? withTail(out, item, tail) : out;
    return ticked === undefined ? tailed : withTick(tailed, item, ticked);
  }, text);
}

/** An item's lines, as they are in the file. */
export const linesOf = (text: string, item: Item): string => text.slice(lineStart(text, item.at), lineEnd(text, item.end));

/** Whether the item is all that the one list of its parent holds, with nothing but space round it. */
function onlyChild(text: string, item: Item, parent: Item | undefined): parent is Item {
  if (!parent || parent.unclear || parent.lists.length !== 1) return false;
  const [list] = parent.lists as [List];
  return list.items.length === 1
    && text.slice(list.openEnd, item.at).trim() === '' && text.slice(item.end, list.closeAt).trim() === '';
}

/** The text without the item's lines; a parent left with nothing under it closes on its own line again. */
export function removeItem(text: string, item: Item, parent?: Item): string {
  if (!onlyChild(text, item, parent)) return splice(text, lineStart(text, item.at), lineEnd(text, item.end), '');
  const wrap = /\r?\n[ \t]*$/.exec(text.slice(parent.openEnd, parent.ownEnd))?.[0].length ?? 0;
  return splice(text, parent.ownEnd - wrap, parent.end, '</li>');
}

/** Lines ready to put into a note: with its line ends, and one at the end. */
const fitted = (block: string, eol: string): string => `${block.replace(/\r?\n/g, eol).replace(/\r?\n$/, '')}${eol}`;

/** Puts whole lines at `at`, which has words before it on its line when it does not start one. */
function putLines(text: string, at: number, block: string): string {
  const start = lineStart(text, at);
  const eol = eolOf(text);
  if (text.slice(start, at).trim() === '') return splice(text, start, start, fitted(block, eol));
  return splice(text, at, at, `${eol}${fitted(block, eol)}`);
}

/** A list for a section that has none, under its line of text. */
function newList(text: string, section: Section, block: string): string {
  const eol = eolOf(text);
  const head = section.intro?.end ?? section.end;
  const at = lineEnd(text, head);
  const list = `<ul>${eol}${fitted(block, eol)}</ul>${eol}`;
  return splice(text, at, at, text[at - 1] === '\n' ? list : `${eol}${list}`);
}

/**
 * The text with an item's lines added to a section: before `next`, or at the end of the
 * section's last list.
 */
export function insertItem(text: string, section: Section, block: string, next?: Item): string {
  if (next) return putLines(text, next.at, block);
  const list = section.lists.at(-1);
  return list ? putLines(text, list.closeAt, block) : newList(text, section, block);
}

/**
 * The text with the tail of `empty`, an item with no words, put back behind the words of the
 * item before it, and that line gone; what hung under it hangs under the words again.
 */
export function joinTail(text: string, words: Item, empty: Item): string {
  let joined: string;
  if (empty.lists.length) {
    const wrap = /\r?\n[ \t]*$/.exec(text.slice(empty.openEnd, empty.ownEnd))?.[0].length ?? 0;
    joined = splice(text, words.closeAt, empty.ownEnd - wrap, '');
  } else joined = removeItem(text, empty);
  // over the space Enter left behind the words
  const at = tailAt(joined, words.openEnd, words.closeAt);
  const left = /^[ \t]*/.exec(joined.slice(at))![0].length;
  return splice(joined, at, at + left, ` <code>${codeOf(empty.tail!)}</code>`);
}
