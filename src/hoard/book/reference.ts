// Whether our reading of a page is a browser's. The converter and its check walk the page
// with one tokenizer, so words it loses are lost to both unseen. The window has a real
// parser: a page the two read differently is not made into a book. Pure, and it changes
// nothing it is given.
import { unlinked } from './check.ts';
import { noteIds, type Page } from './page.ts';
import { plain, unfit, type Run, type Unit } from './source.ts';

/** What is used of a DOM Node. */
export interface BrowserNode {
  readonly nodeType: number;
  readonly nodeName: string;
  readonly nodeValue: string | null;
  readonly childNodes: ArrayLike<BrowserNode>;
  readonly id?: string;
  /** An element's own style; a class is not looked up. */
  readonly style?: { readonly display: string; readonly visibility: string };
  /** The attribute: true, or 'until-found', for words kept out of sight. */
  readonly hidden?: boolean | string;
}

/** The first word the two readings differ at, and each from there. */
export interface Misreading { at: number; shown: string; read: string }

/** Each parts the words before it from those after, as our reading has it. */
const PARTING = new Set(['ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BR', 'CAPTION', 'CENTER', 'DD', 'DETAILS', 'DIALOG', 'DIV', 'DL', 'DT', 'FIELDSET',
  'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HGROUP', 'HR', 'LEGEND', 'LI', 'MAIN', 'MENU', 'NAV', 'OL', 'P',
  'PRE', 'SEARCH', 'SECTION', 'SUMMARY', 'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL']);
// Our reading takes none of their words, and refuses the chapter that holds one. A body's own
// <title> (upper case; a drawing's is lower) is not here: a browser that finds one there read
// the page's head otherwise than we did.
const UNREAD = new Set(['script', 'style', 'template', 'noscript', 'title']);

// What leaves an inline element in its line. Any other display ends the line there, unseen by our
// reading; so may `inherit`.
const IN_LINE = /^(?:$|inline|contents|ruby|initial|unset|revert)/;

interface Shown {
  lines: string[];
  unread: string[];
  /** How many words stand before the first element whose own style parts or hides words we do not; null for none. */
  styled: number | null;
}

const isUnread = (node: BrowserNode) => node.nodeName !== 'TITLE' && UNREAD.has(node.nodeName.toLowerCase());

/** Whether an element's own style, or its `hidden`, keeps words of its own out of sight. A word inside that shows itself again is not looked for. */
function hides(node: BrowserNode): boolean {
  const { display = '', visibility = '' } = node.style ?? {};
  return (!!node.hidden || display === 'none' || /^(?:hidden|collapse)$/.test(visibility)) && split(read(node).lines).length > 0;
}

/** Whether an element's own style makes a browser show its words otherwise than its name says. One that no chapter can hold does not matter. */
function restyled(node: BrowserNode): boolean {
  const display = node.style?.display ?? '';
  if (unfit(node.nodeName.toLowerCase())) return false;
  return hides(node) || (display !== 'none' && !PARTING.has(node.nodeName) && !IN_LINE.test(display));
}

/** The browser's lines, a bracket in code held as one no link has. */
function gather(node: BrowserNode, code: boolean, out: Shown): Shown {
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === 3) {
      const text = child.nodeValue ?? '';
      out.lines[out.lines.length - 1] += code ? text.replaceAll('[', '\uE004').replaceAll(']', '\uE005') : text;
    }
    if (child.nodeType !== 1) continue;
    if (isUnread(child)) {
      out.unread.push(child.nodeName.toLowerCase());
      continue;
    }
    if (out.styled === null && restyled(child)) out.styled = shownWords(out.lines).length;
    const parts = PARTING.has(child.nodeName);
    if (parts) out.lines.push('');
    gather(child, code || child.nodeName === 'CODE' || child.nodeName === 'PRE', out);
    if (parts) out.lines.push('');
  }
  return out;
}

const read = (node: BrowserNode) => gather(node, false, { lines: [''], unread: [], styled: null });

/** The words of some lines. One of no-break spaces alone is none. */
const split = (lines: readonly string[]) => lines.flatMap((line) => line.split(/[ \t\n\r\f]+/)).filter((word) => /[^\u00a0]/.test(word));
const shownWords = (lines: readonly string[]) => split(lines.map((line) => unlinked(line).replaceAll('\uE004', '[').replaceAll('\uE005', ']')));

/** A unit's words as the page has them: a checkbox is none. */
function unitLines(unit: Unit): string[] {
  const text = (runs: readonly Run[]) => plain(runs.filter((run) => !run.box));
  if (unit.t === 'callout') return unit.lines.map(text);
  return 'runs' in unit ? [text(unit.runs)] : [];
}
const readWords = (units: readonly Unit[]) => split(units.flatMap(unitLines));

function unreadIn(units: readonly Unit[]): string[] {
  const bad = units.flatMap((u) => (u.t === 'bad' ? [u.bad] : u.t === 'heading' ? u.bad : []));
  return bad.filter(({ why, what }) => why === 'unknown' && UNREAD.has(what)).map(({ what }) => what);
}

/** The outermost elements with this id. */
function withId(node: BrowserNode, id: string): BrowserNode[] {
  return Array.from(node.childNodes).flatMap((child) => (child.id === id ? [child] : withId(child, id)));
}

function differ(shown: readonly string[], ours: readonly string[]): Misreading | null {
  const at = shown.findIndex((word, i) => word !== ours[i]);
  if (at === -1 && shown.length === ours.length) return null;
  const from = at === -1 ? shown.length : at;
  return { at: from, shown: shown.slice(from, from + 5).join(' '), read: ours.slice(from, from + 5).join(' ') };
}

/** null when a browser shows the words we read, in our order; else where the two first differ. `body` is the page's, parsed. */
export function misread(page: Page, body: BrowserNode): Misreading | null {
  const units = [...(page.own ? [page.own] : []), ...page.units].sort((a, b) => a.at - b.at);
  const shown = read(body);
  const words = shownWords(shown.lines);
  const found = differ(words, readWords(units)) ?? differ(shown.unread, unreadIn(units));
  if (found) return found;
  const styled = hides(body) ? 0 : shown.styled;
  if (styled !== null) return { at: styled, shown: words.slice(Math.min(styled, words.length - 1)).slice(0, 5).join(' '), read: '' };
  // the words a footnote would take with it
  for (const id of noteIds(page)) {
    const apart = differ(shownWords(withId(body, id).flatMap((el) => read(el).lines)), readWords(page.units.filter((u) => u.ids.includes(id))));
    if (apart) return apart;
  }
  return null;
}
