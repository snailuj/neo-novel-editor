// The words of a note that something is said of, in its editor: those its comments and kept
// suggestions are on, those a search found, and those of the card the writer is at. They are
// drawn with CSS highlights, as on NEO's own pages, so the note's text stays the editor's
// alone, and are drawn again after each change, scroll or press. Between two readings of the
// comments the places move along with what is typed.
//
// A table's cell and a block shown whole are drawn out of the editor's reach, and their words
// are found by their letters; the cell with the caret has an editor of its own, and is asked.
import { StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { editorAtCaret, gridOf } from '../../note-editor/cell-state.ts';
import { inCells } from '../../note-editor/host.ts';
import { linkAt, openDrawn } from '../../note-editor/links.ts';
import { modelField } from '../../note-editor/state.ts';
import { cellsOf, seated } from '../../note-editor/table-widget.ts';
import { pointIn, rangeIn } from '../wiki/points.ts';
import { byteAt, lettersBefore, readText, spanOf, type Span } from './note-places.ts';
import { shownField, wordsOf } from './note-signs.ts';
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

/** What the note's own editor does not draw: a cell of a table, or a block shown whole. */
interface Piece {
  el: HTMLElement;
  source: string;
  /** Where its source begins in the note. */
  from: number;
  inTable: boolean;
  /** The editor in it, and where in the note what that holds begins. */
  typed: { view: EditorView; from: number } | null;
}

/** The piece that holds these bytes, while it is on screen. */
function pieceOf(view: EditorView, { from, to }: Span): Piece | null {
  const model = view.state.field(modelField, false);
  const block = model?.blocks.find((b) => b.from <= from && to <= b.to);
  const box = block && [...view.contentDOM.querySelectorAll<HTMLElement>('.hne-block, .hne-table')].find((b) => view.posAtDOM(b) === block.from);
  if (!box) return null;
  const grid = box.matches('.hne-table') ? gridOf(model!, block) : null;
  if (!grid) return { el: box.lastElementChild as HTMLElement, source: view.state.sliceDoc(block.from, block.to), from: block.from, inTable: false, typed: null };
  const cell = grid.cells.find((c) => block.from + c.from <= from && to <= block.from + c.to);
  const el = cell && cellsOf(box)[cell.index];
  if (!el) return null;
  const seat = seated.get(box);
  return { el, source: view.state.sliceDoc(block.from + cell.from, block.from + cell.to), from: block.from + cell.from, inTable: true, typed: seat?.cell === el ? seat.typed() : null };
}

/** A stretch of what an editor holds, as a range of what it has on screen. */
function drawnIn(view: EditorView, span: Span): Range | null {
  const from = Math.max(span.from, view.viewport.from);
  const to = Math.min(span.to, view.viewport.to);
  if (from >= to) return null;
  const [start, end] = [view.domAtPos(from, 1), view.domAtPos(to, -1)];
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}

/** Bytes of the note as a range of what is on screen, or null while they are not. */
function onScreen(view: EditorView, span: Span): Range | null {
  const at = pieceOf(view, span);
  if (!at) return drawnIn(view, span);
  if (at.typed) return drawnIn(at.typed.view, { from: span.from - at.typed.from, to: span.to - at.typed.from });
  const [off, end] = [span.from, span.to].map((byte) => lettersBefore(at.source, byte - at.from, at.inTable)) as [number, number];
  return rangeIn(at.el, off, end - off);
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

export interface NoteWordsOptions {
  /** The writer came to words that have a card, or left them. */
  chose(chosen: Chosen | null): void;
  /** The writer asked for that card, or what stands in its place, from the keyboard; false when there is none. */
  toCard(): boolean;
}

export function noteWords(o: NoteWordsOptions) {
  let chosen: Chosen | null = null;
  // where the last press began, for one that ends elsewhere was a drag
  let began = { x: 0, y: 0 };
  let note: EditorView | null = null;
  // words selected in a block shown whole, which are no selection of the editor's
  let picked: Span | null = null;

  function paint(view: EditorView) {
    if (!CSS.highlights) return;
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

  /** Where nothing is typed a finger's tap moves no caret, and the card of the words tapped goes by it. */
  function point(view: EditorView, { clientX: x, clientY: y }: MouseEvent) {
    const at = getSelection()?.isCollapsed === false ? null : view.posAtCoords({ x, y });
    if (at !== null) view.dispatch({ selection: { anchor: at }, userEvent: 'select.pointer' });
  }

  /** A press on words that no editor draws, which none hears. */
  function pressed(view: EditorView, e: MouseEvent) {
    const target = e.target as Element;
    const el = target.closest('.hne-block > :last-child, .hne-cell-read');
    if (!el) {
      if (view.state.readOnly && !e.defaultPrevented) point(view, e);
      return;
    }
    const link = target.closest('.hne-block') && linkAt(target);
    if (link && Math.hypot(e.clientX - began.x, e.clientY - began.y) < DRAG) {
      e.preventDefault();
      openDrawn(view, link, e.ctrlKey || e.metaKey);
      return;
    }
    const caret = document.caretRangeFromPoint(e.clientX, e.clientY);
    const here = (s: Span) => { const words = onScreen(view, s); return !!caret && !!words && words.isPointInRange(caret.startContainer, caret.startOffset); };
    const mark = view.state.field(placedField).find((p) => p.id && here(p));
    const typed = view.state.field(shownField).marks.findIndex((m) => pieceOf(view, m)?.el === el && here(m));
    choose(mark ? { mark: mark.id } : typed === -1 ? null : { typed });
    paint(view);
  }

  /** The words of a block shown whole that a press has selected, by their bytes. */
  function pickedIn(view: EditorView): Span | null {
    const sel = getSelection();
    const box = sel && !sel.isCollapsed && sel.anchorNode?.parentElement?.closest<HTMLElement>('.hne-block');
    const start = box && view.contentDOM.contains(box) ? view.posAtDOM(box) : null;
    const at = start === null ? null : pieceOf(view, { from: start, to: start + 1 });
    if (!at) return null;
    const range = sel!.getRangeAt(0);
    const [from, to] = [pointIn([at.el], range.startContainer, range.startOffset), pointIn([at.el], range.endContainer, range.endOffset)];
    return from && to && { from: at.from + byteAt(at.source, from.off, false, readText), to: at.from + byteAt(at.source, to.off, true, readText) };
  }

  /**
   * A press on the words of a block shown whole. The caret comes to the block, so that nothing
   * elsewhere is still selected, and the drag is followed here: as the keyboard comes, the editor
   * puts the browser's selection back where the caret is, which would end a drag of the browser's.
   */
  function pick(view: EditorView, box: HTMLElement, e: MouseEvent) {
    const start = document.caretRangeFromPoint(e.clientX, e.clientY);
    const drag = ({ clientX, clientY }: MouseEvent) => {
      const end = document.caretRangeFromPoint(clientX, clientY);
      if (start && end) getSelection()?.setBaseAndExtent(start.startContainer, start.startOffset, end.startContainer, end.startOffset);
    };
    // a word or a line chosen by clicking again is the browser's to find
    if (e.detail < 2) {
      e.preventDefault();
      view.contentDOM.focus({ preventScroll: true });
      view.dispatch({ selection: { anchor: view.posAtDOM(box) } });
      window.addEventListener('mousemove', drag);
    }
    window.addEventListener('mouseup', () => {
      window.removeEventListener('mousemove', drag);
      picked = pickedIn(view);
    }, { once: true, capture: true });
  }

  /** The caret came to a place, in the text or in a cell. */
  const came = EditorView.domEventObservers({ focus: () => { if (note) choose(chosenAt(note.state)); } });
  // the editor's own Mod-Enter, on a link, comes before it
  const toCard = keymap.of([{ key: 'Mod-Enter', run: () => o.toCard() }]);

  const extension: Extension = [
    placedField,
    EditorView.updateListener.of(({ view, transactions }) => {
      const moved = transactions.some((tr) => tr.docChanged || tr.selection);
      const told = transactions.some((tr) => tr.effects.length);
      if (transactions.some((tr) => tr.docChanged || !tr.newSelection.eq(tr.startState.selection))) picked = null;
      const at = chosenAt(view.state);
      // words clicked in a block shown whole have no caret in them: a scroll, or comments read again, leaves them chosen
      if ((moved || (told && at)) && (editorAtCaret(view).hasFocus || transactions.some((tr) => tr.isUserEvent('select')))) choose(at);
      else if (chosen && !spanFor(view.state, chosen)) choose(null);
      paint(view);
    }),
    came,
    toCard,
    inCells.of([came, toCard]),
  ];

  return {
    extension,
    /** Hears what the editor does not, once it is on the page. */
    started(view: EditorView) {
      note = view;
      view.contentDOM.addEventListener('mousedown', (e) => {
        began = { x: e.clientX, y: e.clientY };
        picked = null;
        // the room beside its button is the box's too
        const box = (e.target as Element).closest('button') ? null : (e.target as Element).closest<HTMLElement>('.hne-block');
        if (box && !e.button) pick(view, box, e);
      });
      view.contentDOM.addEventListener('click', (e) => { pressed(view, e); });
      view.contentDOM.addEventListener('keydown', (e) => {
        if (!e.ctrlKey && !e.metaKey) picked = null;
        const link = e.key === 'Enter' && (e.target as Element).closest('.hne-block') && linkAt(e.target);
        if (link) openDrawn(view, link, false);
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
      picked = null;
      if (pieceOf(view, span)?.inTable !== false) view.dispatch({ selection: { anchor: span.from, head: span.to }, userEvent: 'select.card' });
      choose(card);
      bring(view, span);
    },
    /** The bytes the writer has selected, in the text, in a cell or in a block shown whole. */
    selected(view: EditorView): Span {
      if (picked) return picked;
      const cell = pieceOf(view, view.state.selection.main)?.typed;
      if (!cell) return wordsOf(view.state, view.state.selection.main);
      const { from, to } = wordsOf(cell.view.state, cell.view.state.selection.main);
      return { from: cell.from + from, to: cell.from + to };
    },
    /** The editor has gone. */
    clear() {
      choose(null);
      for (const name of ALL) CSS.highlights?.delete(HIGHLIGHT(name));
    },
  };

  function bring(view: EditorView, span: Span) {
    view.dispatch({ effects: EditorView.scrollIntoView(span.from, { y: 'center' }) });
    if (pieceOf(view, span)) onScreen(view, span)?.startContainer.parentElement?.scrollIntoView({ block: 'center' });
  }
}
