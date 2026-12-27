// The words of a note that something is said of, in its editor: those its comments and kept
// suggestions are on, those a search found, and those of the card the writer is at. They are
// drawn with CSS highlights, as on NEO's own pages, so the note's text stays the editor's
// alone, and are drawn again after each change, scroll or press. Between two readings of the
// comments the places move along with what is typed.
//
// A table, or another piece the editor shows whole, is drawn by itself out of the editor's
// reach: its words are found by their letters, and its suggestions and links are dressed here.
import { StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, keymap } from '@codemirror/view';
import { partsOf, typedMarks } from '../../librarian/typed-marks.ts';
import { modelField } from '../../note-editor/state.ts';
import { pointIn, rangeIn } from '../wiki/points.ts';
import { byteAt, lettersOf, readText, spanOf, type Span } from './note-places.ts';
import { PARTS, shownField, wordsOf } from './note-signs.ts';
import { NAMES } from './view.ts';

/** What a card is about: a comment or kept suggestion, by its id, or one typed in the note, by its turn. */
export type Chosen = { mark: string } | { typed: number };
export interface Placed extends Span { name: string; id: string }

const FOUND = 'found';
const HIGHLIGHT = (name: string) => (name === FOUND ? 'hoard-wiki-found' : `hoard-pane-${name}`);
const ALL = [...NAMES, FOUND, 'active'];
/** Pixels a press may move and still be a click. */
const DRAG = 4;

const place = StateEffect.define<{ found: boolean; words: readonly Placed[] }>();
const placedField = StateField.define<readonly Placed[]>({
  create: () => [],
  update(was, tr) {
    let now = tr.docChanged ? was.map((p) => ({ ...p, from: tr.changes.mapPos(p.from, 1), to: tr.changes.mapPos(p.to, -1) })) : was;
    for (const effect of tr.effects) if (effect.is(place)) now = [...now.filter((p) => (p.name === FOUND) !== effect.value.found), ...effect.value.words];
    return now;
  },
});

const letters = (html: string) => lettersOf(html, readText);

/** The piece shown whole that holds these bytes, with how many letters of its own controls come before its first. */
function boxOf(view: EditorView, { from, to }: Span): { box: HTMLElement; source: string; from: number; lead: number } | null {
  const block = view.state.field(modelField, false)?.blocks.find((b) => b.from <= from && to <= b.to);
  const box = block && [...view.contentDOM.querySelectorAll<HTMLElement>('.hne-block')].find((b) => view.posAtDOM(b) === block.from);
  if (!box) return null;
  const source = view.state.sliceDoc(block.from, block.to);
  return { box, source, from: block.from, lead: Math.max(0, box.textContent.length - letters(source).length) };
}

/** Bytes of the note as a range of what is on screen, or null while they are not. */
function onScreen(view: EditorView, span: Span): Range | null {
  const at = boxOf(view, span);
  if (at) {
    const words = view.state.sliceDoc(span.from, span.to);
    return rangeIn(at.box, at.lead + letters(at.source.slice(0, span.from - at.from)).length, letters(words).length);
  }
  const from = Math.max(span.from, view.viewport.from);
  const to = Math.min(span.to, view.viewport.to);
  if (from >= to) return null;
  const [start, end] = [view.domAtPos(from, 1), view.domAtPos(to, -1)];
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}

/** Wraps len characters of the line's text from off, each stretch of text in a wrapper of its own. */
function wrap(line: Element, off: number, len: number, wrapper: () => HTMLElement): void {
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  let at = 0;
  for (const node of nodes) {
    const size = node.data.length;
    const [from, to] = [Math.max(off - at, 0), Math.min(off + len - at, size)];
    at += size;
    if (from >= to) continue;
    if (to < size) node.splitText(to);
    const words = from ? node.splitText(from) : node;
    const around = wrapper();
    words.replaceWith(around);
    around.append(words);
  }
}

/** Suggestions typed in a piece shown whole, drawn as in the text, and its links given to the keyboard. */
function dress(view: EditorView, box: HTMLElement): void {
  box.dataset['dressed'] = '';
  for (const link of box.querySelectorAll<HTMLElement>('[data-href]')) {
    link.tabIndex = 0;
    link.setAttribute('role', 'link');
  }
  const from = view.posAtDOM(box);
  const at = boxOf(view, { from, to: from + 1 });
  if (!at?.source.includes('{')) return;
  const off = (byte: number) => at.lead + letters(at.source.slice(0, byte)).length;
  for (const { part, span } of typedMarks(at.source).flatMap((mark) => partsOf(at.source, mark))) {
    wrap(box, off(span[0]), off(span[1]) - off(span[0]), () => {
      const around = document.createElement(PARTS[part].tagName);
      around.className = PARTS[part].class;
      return around;
    });
  }
}

/** The card of the words the caret is in. Words selected are for a new comment, so no card stands over its button. */
function chosenAt(state: EditorState): Chosen | null {
  const { empty, head } = state.selection.main;
  if (!empty) return null;
  const holds = (s: Span) => s.from <= head && head <= s.to && s.from < s.to;
  const [mark] = state.field(placedField).filter((p) => p.id && holds(p)).sort((a, b) => (a.to - a.from) - (b.to - b.from));
  if (mark) return { mark: mark.id };
  const typed = state.field(shownField).marks.findIndex(holds);
  return typed === -1 ? null : { typed };
}

const spanFor = (state: EditorState, chosen: Chosen): Span | undefined => ('mark' in chosen
  ? state.field(placedField).find((p) => p.id === chosen.mark) : state.field(shownField).marks[chosen.typed]);

/** The address of the link typed as [[words]] that the caret is in. */
function typedLinkAt(state: EditorState): string | null {
  const { head } = state.selection.main;
  let href: string | null = null;
  state.field(shownField).words.between(head, head, (_from, _to, deco: Decoration) => { href ??= (deco.spec as { attributes?: Record<string, string> }).attributes?.['data-href'] ?? null; });
  return href;
}

export interface NoteWordsOptions {
  /** The writer came to words that have a card, or left them. */
  chose(chosen: Chosen | null): void;
  /** The writer asked for that card, or what stands in its place, from the keyboard; false when there is none. */
  toCard(): boolean;
  open(href: string): void;
}

export function noteWords(o: NoteWordsOptions) {
  let chosen: Chosen | null = null;
  // where the last press began, for one that ends elsewhere was a drag
  let began = { x: 0, y: 0 };

  function paint(view: EditorView) {
    if (!CSS.highlights) return;
    for (const box of view.contentDOM.querySelectorAll<HTMLElement>('.hne-block:not([data-dressed])')) dress(view, box);
    const at = chosen && spanFor(view.state, chosen);
    const words = Map.groupBy([...view.state.field(placedField), ...(at ? [{ ...at, name: 'active' }] : [])], (p) => p.name);
    for (const name of ALL) {
      const ranges = (words.get(name) ?? []).flatMap((p) => (p.from < p.to ? onScreen(view, p) ?? [] : []));
      if (ranges.length) CSS.highlights.set(HIGHLIGHT(name), new Highlight(...ranges));
      else CSS.highlights.delete(HIGHLIGHT(name));
    }
  }

  function choose(next: Chosen | null) {
    if (JSON.stringify(next) === JSON.stringify(chosen)) return;
    chosen = next;
    o.chose(next);
  }

  /** A press in a piece shown whole, which the editor does not hear. */
  function pressed(view: EditorView, e: MouseEvent) {
    const box = (e.target as Element).closest<HTMLElement>('.hne-block');
    if (!box) return;
    const link = (e.target as Element).closest('[data-href]');
    if (link && Math.hypot(e.clientX - began.x, e.clientY - began.y) < DRAG) {
      e.preventDefault();
      o.open(link.getAttribute('data-href')!);
      return;
    }
    const caret = document.caretRangeFromPoint(e.clientX, e.clientY);
    const here = (s: Span) => { const words = onScreen(view, s); return !!caret && !!words && words.isPointInRange(caret.startContainer, caret.startOffset); };
    const mark = view.state.field(placedField).find((p) => p.id && here(p));
    const typed = view.state.field(shownField).marks.findIndex((m) => boxOf(view, m)?.box === box && here(m));
    choose(mark ? { mark: mark.id } : typed === -1 ? null : { typed });
    paint(view);
  }

  const extension: Extension = [
    placedField,
    EditorView.updateListener.of(({ view, transactions }) => {
      const moved = transactions.some((tr) => tr.docChanged || tr.selection || tr.effects.length);
      if (moved && (view.hasFocus || transactions.some((tr) => tr.isUserEvent('select')))) choose(chosenAt(view.state));
      else if (chosen && !spanFor(view.state, chosen)) choose(null);
      paint(view);
    }),
    EditorView.domEventObservers({ focus: (_e, view) => { choose(chosenAt(view.state)); } }),
    keymap.of([{ key: 'Mod-Enter', run(view) {
      const href = typedLinkAt(view.state);
      if (href) o.open(href);
      return !!href || o.toCard();
    } }]),
  ];

  return {
    extension,
    /** Hears what the editor does not, once it is on the page. */
    started(view: EditorView) {
      view.contentDOM.addEventListener('mousedown', ({ clientX: x, clientY: y }) => { began = { x, y }; });
      view.contentDOM.addEventListener('click', (e) => { pressed(view, e); });
      view.contentDOM.addEventListener('keydown', (e) => {
        const link = e.key === 'Enter' && (e.target as Element).closest('.hne-block [data-href]');
        if (link) o.open(link.getAttribute('data-href')!);
      });
      paint(view);
    },
    /** The words the comments are on, as last read. */
    place(view: EditorView, words: readonly Placed[]) { view.dispatch({ effects: place.of({ found: false, words }) }); },
    /** Words a search found, marked and brought to the middle; null takes the mark away. False when the note has no such words in sight to bring. */
    find(view: EditorView, spot: Parameters<typeof spanOf>[1] | null): boolean {
      const span = spot && spanOf(view.state.sliceDoc(), spot, readText);
      view.dispatch({ effects: place.of({ found: true, words: span ? [{ ...span, name: FOUND, id: '' }] : [] }) });
      if (!span || span.from < view.state.field(shownField).first) return false;
      bring(view, span);
      return true;
    },
    /** The words of a card, selected and brought to the middle. The focus stays with the card. */
    show(view: EditorView, card: Chosen) {
      const span = spanFor(view.state, card);
      if (!span) return;
      if (!boxOf(view, span)) view.dispatch({ selection: { anchor: span.from, head: span.to }, userEvent: 'select.card' });
      choose(card);
      bring(view, span);
    },
    /** The bytes the writer has selected: the editor's selection, or words of a piece it shows whole. */
    selected(view: EditorView): Span {
      const sel = getSelection();
      const box = sel?.anchorNode?.parentElement?.closest<HTMLElement>('.hne-block');
      const at = box && sel && !sel.isCollapsed && view.contentDOM.contains(box) ? boxOf(view, { from: view.posAtDOM(box), to: view.posAtDOM(box) + 1 }) : null;
      if (!at) return wordsOf(view.state, view.state.selection.main);
      const range = sel!.getRangeAt(0);
      const [start, end] = [pointIn([at.box], range.startContainer, range.startOffset), pointIn([at.box], range.endContainer, range.endOffset)];
      if (!start || !end) return view.state.selection.main;
      const byte = (off: number, isEnd: boolean) => at.from + byteAt(at.source, off - at.lead, isEnd, readText);
      return { from: byte(start.off, false), to: byte(end.off, true) };
    },
    /** The editor has gone. */
    clear() {
      choose(null);
      for (const name of ALL) CSS.highlights?.delete(HIGHLIGHT(name));
    },
  };

  function bring(view: EditorView, span: Span) {
    view.dispatch({ effects: EditorView.scrollIntoView(span.from, { y: 'center' }) });
    const at = boxOf(view, span);
    if (at) onScreen(view, span)?.startContainer.parentElement?.scrollIntoView({ block: 'center' });
  }
}
