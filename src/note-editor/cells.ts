// Typing in a table cell. The note's own editor draws a table as one block; the cell with
// the caret holds a small editor for that cell's words. Every edit there is sent on as an
// edit to that cell's stretch of the note, and the note decides: the small editor only shows
// what the note took. The note's selection says which cell has the caret, and the note's
// history undoes, so there is one text, one caret and one history.
//
//   resting    a press or an arrow puts the caret in -> typing, or read-only
//   typing     text goes to the note; Tab, Enter, the arrows and Esc move the caret on
//   composing  as typing, and nothing redraws the cell until the word is done
//   read-only  the same moves, no text; the strip says why (filled.ts)
//   chosen     a draft status: its button has the keyboard, and the page what it does (status-cell.ts)
//   cut short  the caret had to leave its cell in the middle of a word: the note's box has the
//              keyboard for a second or so and the rest of the word goes nowhere (away)
//   as HTML    the whole table as source, until the caret leaves it
//
// An undo or a change from outside moves the caret with the note's selection
// (keep-place.ts). A blur keeps the cell, a note that turns read-only lets it go.

import { historyKeymap, isolateHistory, redo, undo } from '@codemirror/commands';
import { Annotation, EditorState, Prec, Transaction, type AnnotationType, type Extension } from '@codemirror/state';
import { EditorView, keymap, runScopeHandlers, ViewPlugin, type PluginValue, type Rect, type ViewUpdate } from '@codemirror/view';
import { alter, cellMoves, erasesBeside, keepsTables, textMoves } from './cell-moves.ts';
import { cellEditors, enterCell, gridOf, placeField, tableAround, typedInto, wordsIn, type Place } from './cell-state.ts';
import { chooser, hungFrom } from './chooser.ts';
import { settle } from './compose.ts';
import { draftField, setDraft, shifted, type Draft } from './draft.ts';
import { enterNow } from './enter-now.ts';
import { EMPTY, LOCKED, MARKED } from './filled.ts';
import { nameOf } from './grid.ts';
import { cellGuard, effectsOf } from './guard.ts';
import { inCells, noteHost } from './host.ts';
import { keepPlace } from './keep-place.ts';
import { linkState } from './links.ts';
import { live } from './live.ts';
import { parseCell } from './model.ts';
import { difference } from './patch.ts';
import { shownIn as typedIn } from './phone.ts';
import { dropRest, printed } from './press.ts';
import { drawnSelection } from './selection.ts';
import { modelField, rawChanges, reshape, throughCell, trusted } from './state.ts';
import { buttonIn, CHOOSING, drawChoice, lookOf, statusCells, takesKey } from './status-cell.ts';
import { cellsOf, fillCell, leaveStrip, openMore, say, seated, showActs, shownIn, tableBox } from './table-widget.ts';
import { theme } from './theme.ts';

/** Marks what the note tells the cell's editor, so it is not sent back. */
const fromNote = Annotation.define<boolean>();

interface Seat {
  box: HTMLElement;
  cell: HTMLElement;
  lock: Place["lock"];
  /** The cell's editor, or null for one that is not a run of words. */
  view: EditorView | null;
  /** How the file lays the cell's tags out around its words. */
  lead: string;
  trail: string;
}

/** The caret's cell and where it is on screen. */
interface Found {
  place: Place;
  box: HTMLElement;
  cell: HTMLElement;
}

/** One of a transaction's marks, for the one that stands for it in the note. */
function carry<T>(tr: Transaction, kind: AnnotationType<T>): Annotation<T>[] {
  const value = tr.annotation(kind);
  return value === undefined ? [] : [kind.of(value)];
}

/**
 * What the writer did, without saying it was with a pointer: at that CodeMirror puts the
 * browser's selection in the note, which takes the focus, and a phone's keyboard, off the cell.
 */
function named(tr: Transaction): Annotation<string>[] {
  const event = tr.annotation(Transaction.userEvent);
  return event ? [Transaction.userEvent.of(event.replace(/^select\.pointer$/, "select"))] : [];
}

type Layout = Pick<Seat, "lead" | "trail">;

const words = ({ lead, trail }: Layout, content: string): string => content.slice(lead.length, content.length - trail.length);

function layoutOf(content: string): Layout {
  const { from, to } = wordsIn(content);
  return { lead: content.slice(0, from), trail: content.slice(to) };
}

/** Whether a cell is still laid out as it was. A space typed at the end of its words is one of them, not layout. */
function laidOutAs(was: Layout, content: string): boolean {
  if (!content.startsWith(was.lead) || !content.endsWith(was.trail) || content.length < was.lead.length + was.trail.length) return false;
  const { lead, trail } = layoutOf(words(was, content));
  return !lead && !trail;
}

/** What the strip says of the caret's cell. */
function saying(state: EditorState, place: Place, held: string): string {
  const { lock, filled } = place;
  if (lock) return (lock === "choice" && lookOf(state.facet(statusCells)!, place).fixed) || LOCKED[lock];
  if (!filled) return "";
  if (!held.trim()) return EMPTY;
  return /<(?!br\b|a\b)[a-z]/i.test(held) ? MARKED : "";
}

/** What was said with each row or column that went in or came out. */
const reshapes = ({ transactions }: ViewUpdate): string[] => transactions.flatMap((tr) => effectsOf(tr, reshape));

/** The note's own undo and redo, from inside a cell. */
const historyOf = (note: EditorView): Extension => [
  keymap.of(historyKeymap.map(({ run, shift, ...rest }) => ({ ...rest, ...(run && { run: () => run(note) }), ...(shift && { shift: () => shift(note) }) }))),
  // a phone's keyboard asks for these with no key
  EditorView.domEventHandlers({
    beforeinput(event) {
      const back = { historyUndo: undo, historyRedo: redo }[event.inputType];
      if (!back) return false;
      event.preventDefault();
      return back(note);
    },
  }),
];

/** A pause this long, in milliseconds, and the next key is no longer of the word before it. */
const PAUSE = 1000;

/** Whether a key can be of the word that was being composed. */
const ofWord = (event: KeyboardEvent): boolean =>
  event.isComposing || /^(Process|Dead)$/.test(event.key) || (printed(event) && /[\p{L}\p{M}\p{N}]/u.test(event.key));

/** Whether a key ends the word, or was meant to mend it. */
const endsWord = (event: KeyboardEvent): boolean => printed(event) || /^(Backspace|Delete|Enter)$/.test(event.key);

/**
 * Takes the keyboard to the note's own box, which holds no text: that ends a word being
 * composed where it is. The input method would otherwise put the whole word, or go on with the
 * rest of it, in the text the caret has gone to. The note has the keyboard back after a pause,
 * so that whatever is pressed then begins there, and at any key that is not of the word. The
 * space or sign behind the word goes with it, and so does a key that was meant to mend it.
 */
function away(note: EditorView): void {
  const { dom } = note;
  const { ownerDocument: document } = dom;
  let timer: ReturnType<typeof setTimeout>;
  let last: number;
  const wait = (): void => {
    last = performance.now();
    clearTimeout(timer);
    timer = setTimeout(() => { if (document.activeElement === dom) note.focus(); }, PAUSE);
  };
  const key = (event: KeyboardEvent): void => {
    if (event.target !== dom || /^(Shift|Control|Alt|Meta|AltGraph|CapsLock)$/.test(event.key)) return;
    // the clock is asked too: in a busy page the key can come before the timer that is due
    const going = performance.now() - last < PAUSE;
    if (going && ofWord(event)) {
      event.preventDefault();
      return wait();
    }
    note.focus();
    const lost = going && endsWord(event);
    if (lost) dropRest(note);
    if (lost || runScopeHandlers(note, event, "editor")) event.preventDefault();
  };
  const blur = ({ relatedTarget }: FocusEvent): void => {
    // the window has gone to the back, and the box is still where its keyboard returns to
    if (document.activeElement === dom) return;
    clearTimeout(timer);
    dom.removeEventListener("keydown", key);
    dom.removeEventListener("blur", blur);
    dom.removeAttribute("tabindex");
    // the focus was taken off and given to nothing, as on a mouse button let go (see Keeper.hold)
    if (!relatedTarget) setTimeout(() => { if (dom.isConnected && document.activeElement === document.body) note.focus(); });
  };
  dom.tabIndex = -1;
  dom.addEventListener("keydown", key);
  dom.addEventListener("blur", blur);
  // with the cell drawn away the browser leaves its selection in the text, and composes there
  document.getSelection()?.removeAllRanges();
  dom.focus({ preventScroll: true });
  wait();
}

class Keeper implements PluginValue {
  private seat: Seat | null = null;
  private focused = false;
  /** Whether the writer has just asked for a cell. */
  private asked = false;
  /** Whether another hand's change takes the caret out of its cell in the middle of a word. */
  private cutShort = false;
  /** The cell's own edit while the note is taking it in. */
  private sending: Transaction | null = null;
  /** What was last taken out of the table, until the writer goes on. */
  private gone = "";

  private readonly note: EditorView;

  /** What had the focus as the mouse went up. */
  private held: Element | null = null;

  constructor(note: EditorView) {
    this.note = note;
    const { defaultView } = note.dom.ownerDocument;
    defaultView?.addEventListener("mousedown", this.finish, true);
    defaultView?.addEventListener("mouseup", this.hold, true);
    defaultView?.addEventListener("mouseup", this.keep);
  }

  /** Before anything is drawn, which can drop the focus. */
  update(update: ViewUpdate): void {
    this.asked = update.transactions.some((tr) => tr.effects.some((e) => e.is(enterCell)));
    this.cutShort = !!this.seat?.view?.compositionStarted && !update.state.field(placeField, false)
      && update.transactions.some((tr) => tr.docChanged && tr.annotation(Transaction.addToHistory) === false);
    // a word being composed would go on in the new row or column, if its editor went along
    if (this.seat?.view?.compositionStarted && reshapes(update).length) seated.delete(this.seat.box);
    const { activeElement } = this.note.dom.ownerDocument;
    // a status pressed in a note that is only read has the keyboard with no caret in its cell, and keeps it;
    // so does a task's box, where a space meant for it would be typed over the words selected
    const byItself = !!activeElement?.matches(".hne-task") || (!!activeElement?.matches(".hne-choice") && activeElement.parentElement !== this.seat?.cell);
    this.focused = this.asked || (!byItself && this.note.dom.contains(activeElement));
  }

  destroy(): void {
    const { defaultView } = this.note.dom.ownerDocument;
    defaultView?.removeEventListener("mousedown", this.finish, true);
    defaultView?.removeEventListener("mouseup", this.hold, true);
    defaultView?.removeEventListener("mouseup", this.keep);
    cellEditors.delete(this.note);
    this.seat?.view?.destroy();
  }

  /** After the note is drawn: the caret's cell gets its editor, and the last one its words back. */
  settle(update: ViewUpdate): void {
    const typed = this.adopt(update);
    if (this.cutShort && this.focused) away(this.note);
    const place = this.note.state.field(placeField, false) ?? null;
    if (!place && this.ashore()) return;
    const at = place && this.found(place);
    if (at && this.seat?.cell === at.cell && this.seat.lock === at.place.lock) this.take(this.seat, at.place);
    else this.change(at, reshapes(update).length > 0);
    if (this.seat && at) this.tell(this.seat.box, saying(this.note.state, at.place, words(this.seat, this.note.state.sliceDoc(at.place.from, at.place.to))), at.place, update);
    this.focus();
    if (this.seat && at) this.show(this.seat, at.place, !typed && update.transactions.some((tr) => tr.scrollIntoView));
  }

  /** The caret held to where one may rest, and brought in view if asked. */
  private show(seat: Seat, place: Place, scroll: boolean): void {
    if (!this.rested(seat, place) && scroll) this.bring(seat);
  }

  /** Brings the strip up to the caret's cell. */
  private tell(box: HTMLElement, held: string, place: Place, update: ViewUpdate): void {
    const news = reshapes(update);
    if (news.length || update.docChanged || !update.startState.selection.eq(update.state.selection)) this.gone = news.at(-1) ?? "";
    say(box, [this.gone, held, ...showActs(box, place)].filter(Boolean).join(" "), !!news.at(-1));
  }

  /** The caret's cell on screen, or null while its table is scrolled out of what is drawn. */
  private found(place: Place): Found | null {
    const box = tableBox(this.note, place.table);
    const cell = box && cellsOf(box)[place.cell.index];
    return cell ? { place, box, cell } : null;
  }

  /** The caret goes from one cell to another, in or out of a table, or its cell changes kind. After a button's work what the dots hold stays open for the next. */
  private change(at: Found | null, stays: boolean): void {
    const old = this.seat;
    if (old && old.cell === at?.cell) this.rise(old);
    this.seat = at && this.sit(at, stays);
    // before the old editor goes, so a phone's keyboard stays up
    this.focus();
    if (old && old.cell !== at?.cell) this.rise(old);
  }

  /**
   * Gives the cell's editor its own edit back, once the note has taken it: as it was made,
   * so a word being composed is not disturbed. That can set off another, such as the bold
   * that follows a typed `**`, so nothing read of the note before this holds after it.
   */
  private adopt({ docChanged }: ViewUpdate): boolean {
    const { sending } = this;
    this.sending = null;
    if (!sending || docChanged !== sending.docChanged) return false;
    this.seat?.view?.update([sending]);
    return true;
  }

  /** Scrolls a wide table so the cell and its caret show. The note scrolls only up and down (coordsAt). */
  private bring({ view, cell }: Seat): void {
    cell.scrollIntoView({ block: "nearest", inline: "nearest" });
    view?.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main), annotations: fromNote.of(true) });
  }

  /** A caret between the cells of a table, as an undo can leave it, goes to the cell before it. */
  private ashore(): boolean {
    const { state } = this.note;
    const model = state.field(modelField, false);
    const { head, from, to } = state.selection.main;
    const table = model && tableAround(model, from, to);
    const grid = table && typedInto(state, table) ? gridOf(model, table) : null;
    if (!table || !grid) return false;
    const cell = grid.cells.findLast((c) => table.from + c.from <= head) ?? grid.cells[0]!;
    this.note.dispatch({ selection: { anchor: Math.min(Math.max(head, table.from + cell.from), table.from + cell.to) }, effects: this.focused ? enterCell.of(null) : [] });
    return true;
  }

  /** A caret an undo or another hand put on a link's inner edge rests outside it in the cell, so it does in the note. */
  private rested(seat: Seat, place: Place): boolean {
    if (!seat.view || !this.note.state.selection.main.empty) return false;
    const { doc, selection: { main } } = seat.view.state;
    if (!main.empty || main.head === this.within(place, seat, doc.length).head) return false;
    this.note.dispatch({ selection: { anchor: place.from + seat.lead.length + main.head } });
    return true;
  }

  /** What a press does can take the cell's editor away, and with it what a word just composed there means for a link. */
  private readonly finish = (): void => { if (this.seat?.view) settle(this.seat.view); };

  /**
   * NEO takes the focus off all but text fields when the mouse goes up in its side pane
   * (app/startup.js), and to it a locked cell is none. It goes back to that cell, unless it
   * had left before or went somewhere else.
   */
  private readonly hold = (): void => { this.held = this.note.dom.ownerDocument.activeElement; };
  private readonly keep = (): void => {
    const { activeElement, body } = this.note.dom.ownerDocument;
    if (this.seat?.lock && this.held === this.target() && activeElement === body) this.focus();
  };

  private target(): HTMLElement {
    return this.seat ? (this.seat.view?.contentDOM ?? buttonIn(this.seat.cell) ?? this.seat.cell) : this.note.contentDOM;
  }

  private focus(): void {
    const { activeElement } = this.note.dom.ownerDocument;
    if (activeElement === this.note.dom && !this.asked) return;
    if (!this.focused || (!this.asked && activeElement?.isConnected && activeElement.closest(`.hne-table-strip, .cm-tooltip, .${CHOOSING}`))) return;
    const target = this.target();
    if (target === activeElement) return;
    if (this.seat && !this.seat.view) target.focus({ preventScroll: true });
    else (this.seat?.view ?? this.note).focus();
  }

  private sit({ place, box, cell }: Found, stays: boolean): Seat {
    const content = this.note.state.sliceDoc(place.from, place.to);
    const seat: Seat = { box, cell, lock: place.lock, view: null, ...layoutOf(content) };
    cell.classList.add(place.lock && place.lock !== "choice" ? "hne-cell-read" : "hne-cell-on");
    if (place.lock === "blocks" || place.lock === "choice") {
      if (place.lock === "choice") drawChoice(this.note, this.note.state.facet(statusCells)!, cell, place);
      else cell.tabIndex = -1;
      cell.addEventListener("keydown", this.key);
      cellEditors.delete(this.note);
    } else {
      cell.replaceChildren();
      seat.view = this.editor(seat, place, words(seat, content));
      cellEditors.set(this.note, seat.view);
    }
    if (!stays) openMore(box, false);
    seated.set(box, { cell, typed: () => this.typed(seat), caret: () => this.caret(seat), press: (event) => this.press(seat, event), act: (act, byKey) => { alter(this.note, act, 0, byKey); } });
    return seat;
  }

  private rise(seat: Seat): void {
    if (seated.get(seat.box)?.cell === seat.cell) {
      seated.delete(seat.box);
      say(seat.box, "");
      openMore(seat.box, false);
      showActs(seat.box, null);
    }
    if (!this.seat?.view) cellEditors.delete(this.note);
    seat.view?.destroy();
    seat.cell.classList.remove("hne-cell-read", "hne-cell-on");
    seat.cell.removeAttribute("tabindex");
    seat.cell.removeEventListener("keydown", this.key);
    if (!seat.view || !seat.cell.isConnected) return;
    const drawn = shownIn(this.note, seat.box);
    const cell = drawn?.grid.cells[cellsOf(seat.box).indexOf(seat.cell)];
    if (cell) fillCell(seat.cell, this.note.state.sliceDoc(drawn!.table.from + cell.from, drawn!.table.from + cell.to), this.note);
  }

  private editor(seat: Seat, place: Place, doc: string): EditorView {
    const { note } = this;
    const name = () => {
      const { grid, cell } = note.state.field(placeField, false) ?? place;
      return { "aria-label": nameOf(grid, cell) };
    };
    const shown: { view: EditorView | null } = { view: null };
    const state = EditorState.create({
      doc,
      extensions: [
        EditorState.lineSeparator.of("\n"),
        linkState,
        chooser,
        hungFrom(note),
        Prec.highest(keymap.of(cellMoves.map(([key, move]) => ({ key, run: () => move(note) })))),
        historyOf(note),
        drawnSelection(),
        enterNow,
        EditorView.lineWrapping,
        noteHost.of(note.state.facet(noteHost)),
        typedIn.of(shown),
        theme,
        modelField.init(({ doc: text }) => parseCell(text.sliceString(0, text.length, "\n"))),
        live,
        note.state.facet(inCells),
        EditorView.contentAttributes.of(name),
        EditorView.editorAttributes.of({ class: "hne-cell" }),
        place.lock ? [EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.contentAttributes.of({ tabindex: "-1" })] : [],
      ],
    });
    // set in a step of its own, so that the caret is held to where one may rest
    const { state: placed } = state.update({ selection: this.within(place, seat, doc.length), effects: setDraft.of(this.draftIn(place, seat)) });
    shown.view = new EditorView({ state: placed, parent: seat.cell, root: note.root as Document | ShadowRoot, dispatchTransactions: (trs) => trs.forEach((tr) => this.send(seat, tr)) });
    return shown.view;
  }

  /** The note's selection, counted from the cell's words. */
  private within(place: Place, { lead }: Seat, length: number): { anchor: number; head: number } {
    const { anchor, head } = this.note.state.selection.main;
    const to = (pos: number) => Math.min(Math.max(pos - place.from - lead.length, 0), length);
    return { anchor: to(anchor), head: to(head) };
  }

  /** The link being typed in the cell, as the note has it, counted from the cell's words. */
  private draftIn(place: Place, { lead }: Seat): Draft | null {
    const draft = this.note.state.field(draftField, false) ?? null;
    return draft && place.from <= draft.from && draft.to <= place.to ? shifted(draft, -place.from - lead.length) : null;
  }

  /** Offers the note what was done in the cell. The cell's editor changes when the note has (adopt). */
  private send(seat: Seat, tr: Transaction): void {
    const { note } = this;
    const place = note.state.field(placeField, false);
    const [was, draft] = [tr.startState.field(draftField, false) ?? null, tr.state.field(draftField, false) ?? null];
    if (tr.annotation(fromNote) || !(tr.docChanged || tr.selection || was !== draft)) return seat.view!.update([tr]);
    if (!place || this.seat !== seat || (seat.lock && tr.docChanged)) return;
    const start = place.from + seat.lead.length;
    const { anchor, head } = tr.newSelection.main;
    this.sending = tr;
    note.dispatch({
      changes: rawChanges(tr).map((c) => ({ from: start + c.from, to: start + c.to, insert: c.text })),
      selection: { anchor: start + anchor, head: start + head },
      effects: [...(tr.docChanged ? [throughCell.of(place.from)] : []), ...(was !== draft ? [setDraft.of(shifted(draft, start))] : [])],
      annotations: [trusted.of(true), ...named(tr), ...carry(tr, Transaction.addToHistory), ...carry(tr, isolateHistory)],
      scrollIntoView: tr.scrollIntoView,
    });
    this.sending = null;
  }

  /** Brings the cell's editor up to what the note holds. */
  private take(seat: Seat, place: Place): void {
    const { view } = seat;
    if (!view) return;
    const content = this.note.state.sliceDoc(place.from, place.to);
    if (!laidOutAs(seat, content)) Object.assign(seat, layoutOf(content));
    const now = words(seat, content);
    const change = difference(view.state.sliceDoc(), now);
    const selection = this.within(place, seat, now.length);
    const { anchor, head } = view.state.selection.main;
    const draft = this.draftIn(place, seat);
    const redrafted = JSON.stringify(draft) !== JSON.stringify(view.state.field(draftField, false) ?? null);
    const renamed = view.contentDOM.getAttribute("aria-label") !== nameOf(place.grid, place.cell);
    if (!change && !renamed && !redrafted && anchor === selection.anchor && head === selection.head) return;
    const moved = change ? view.state.selection.map(view.state.changes(change)).main : view.state.selection.main;
    // a selection set in so many words ends a composition, so one that lands there by itself is left to,
    // but not one whose ends the change has moved past each other (keep-place.ts)
    const lands = moved.from <= moved.to && moved.anchor === selection.anchor && moved.head === selection.head;
    view.dispatch({ ...(change && { changes: change }), ...(!lands && { selection }), ...(redrafted && { effects: setDraft.of(draft) }), annotations: [fromNote.of(true), trusted.of(true)] });
  }

  private readonly key = (event: KeyboardEvent): void => {
    if (!takesKey(event) && runScopeHandlers(this.note, event, "editor")) event.preventDefault();
  };

  /** The cell's editor, and where in the note what it holds begins. */
  private typed({ view, lead }: Seat): { view: EditorView; from: number } | null {
    const place = this.note.state.field(placeField, false);
    return view && place ? { view, from: place.from + lead.length } : null;
  }

  private caret({ view, cell }: Seat): Rect | null {
    return view?.coordsAtPos(view.state.selection.main.head) ?? cell.getBoundingClientRect();
  }

  /** Lets the cell's new editor place the caret for the press that opened it, and follow the drag. */
  private press({ view, cell }: Seat, event: MouseEvent): void {
    if (!view || view.contentDOM.contains(event.target as Node)) return;
    const { clientX, clientY, screenX, screenY, button, buttons, detail } = event;
    const View = cell.ownerDocument.defaultView!;
    view.contentDOM.dispatchEvent(new View.MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX, clientY, screenX, screenY, button, buttons, detail }));
  }
}

const keeper = ViewPlugin.fromClass(Keeper);

/** The note's keys while a cell has the caret: the app hands some of them to the note (note-edit.ts). */
function forward(note: EditorView, event: KeyboardEvent): boolean {
  const strip = note.dom.ownerDocument.activeElement?.closest(".hne-table-strip");
  if (event.key === "Escape" && strip && note.dom.contains(strip)) {
    leaveStrip(note, strip.parentElement!);
    return true;
  }
  const view = cellEditors.get(note);
  return !!view && runScopeHandlers(view, event, "editor");
}

/** While a cell that is not typed into has the caret, there is no editor in it to answer its keys. */
const blockKeys = keymap.compute([placeField], (state) =>
  /blocks|choice/.test(state.field(placeField)?.lock ?? "") ? cellMoves.map(([key, run]) => ({ key, run })) : []);

export const cells: Extension = [
  placeField,
  cellGuard,
  keepPlace,
  keeper,
  Prec.highest([keymap.of([{ any: forward }]), blockKeys]),
  Prec.highest([keymap.of(textMoves), erasesBeside, keepsTables]),
  EditorView.updateListener.of((update) => update.view.plugin(keeper)?.settle(update)),
  EditorView.editorAttributes.compute([placeField], (state): Record<string, string> => (state.field(placeField) ? { class: "hne-in-cell" } : {})),
];
