// The editor a page or plugin mounts.

import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { html } from '@codemirror/lang-html';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { Compartment, EditorSelection, EditorState, Transaction, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { cellEditors, editorAtCaret, placeField } from './cell-state.ts';
import { cells } from './cells.ts';
import { chooser } from './chooser.ts';
import { activeCommands, runCommand } from './commands.ts';
import { settledDoc } from './draft-edits.ts';
import { draftField, heldPaired, readDraft } from './draft.ts';
import { enterNow } from './enter-now.ts';
import { cellGuard, heldToCell } from './guard.ts';
import { HeldPlace, heldPlaces } from './held-place.ts';
import { unheld } from './held-undo.ts';
import { noteHost, notesChanged, type NoteHit, type NoteHost, type NoteRef } from './host.ts';
import { templateSpec, type Refused, type Template } from './insert-template.ts';
import { heldUncrossed } from './keep-place.ts';
import { leaveDraft, leaving } from './leaving.ts';
import { linkState } from './links.ts';
import { live } from './live.ts';
import { PHONE, shownIn } from './phone.ts';
import { differences, differencesRound } from './patch.ts';
import { heldPress } from './press.ts';
import { drawnSelection } from './selection.ts';
import { modelField, ticksOnly, trusted } from './state.ts';
import { theme } from './theme.ts';
import { snap } from './units.ts';

export type { HeldPlace, NoteHit, NoteHost, NoteRef };
export type Mode = "live" | "source";
export type CommandName =
  | "bold" | "italic" | "strike" | "code" | "link" | "paragraph" | "heading1" | "heading2" | "heading3"
  | "bulletList" | "numberedList" | "taskList" | "quote" | "rule" | "undo" | "redo";

/** What starts a link as it is typed. */
export const LINK_SIGN = PHONE ? "[[" : "[";

export interface EditorOptions {
  doc: string;
  host: NoteHost;
  mode?: Mode;
  /** Nothing in the note may change. */
  readOnly?: boolean;
  /** The note is read: nothing is typed in it, but its task boxes tick. */
  reading?: boolean;
  /** The text box's name for assistive technology. */
  label?: string;
  /** The text has changed, or what the file is to have of it. */
  onChange?(doc: string): void;
  onSelectionChange?(): void;
  extensions?: Extension[];
}

export interface Caret {
  anchor: number;
  head: number;
}

export interface HtmlEditor {
  view: EditorView;
  getDoc(): string;
  /** The note as it would be were the link being typed left now, which is what the file is to have. */
  getSettled(): string;
  /** Opens another note: a new history, the cursor at its first text. */
  setDoc(doc: string): void;
  /**
   * Takes in a change made to this note's file elsewhere, keeping the cursor and the undo history.
   * `caret` is where the text at the cursor stands in `doc`, when that is known: the cursor goes
   * there, and the text round it is not touched, so that a word still being composed goes on.
   */
  update(doc: string, caret?: Caret | null): void;
  /** The host's notes have changed: links look anew, and so does a list of notes that is open. */
  notesChanged(): void;
  getMode(): Mode;
  setMode(mode: Mode): void;
  setReadOnly(on: boolean): void;
  setReading(on: boolean): void;
  isReading(): boolean;
  run(command: CommandName): boolean;
  /** Commands that apply at the cursor now, for toolbar state. */
  active(): Set<CommandName>;
  focus(): void;
  /** The caret's place, or what is chosen, for what is to go there later: it goes along with the edits made until it is released. */
  holdPlace(): HeldPlace;
  /**
   * Puts a template's properties in the head and its body at a place held for it, or else at the
   * caret, as one step. Where none goes in, the note is as it was, and this gives why.
   */
  insertTemplate(template: Template, held?: HeldPlace): Refused | null;
  /** Puts the cursor at an offset in the file, or in the first text after it when that is a tag, and brings it to the top. */
  goTo(offset: number): void;
  destroy(): void;
}

const page: Extension = [chooser, live, cells, PHONE ? [] : leaving, heldPress, EditorView.editorAttributes.of({ class: "hne-editor hne-live" })];

/** The page's own colours, so HTML view reads as well in the dark as live mode does. */
const markup = HighlightStyle.define([
  { tag: [tags.tagName, tags.angleBracket], color: "var(--hne-accent, #0969da)" },
  { tag: [tags.attributeName, tags.comment, tags.documentMeta, tags.processingInstruction], color: "var(--hne-muted, #6e7781)" },
  { tag: [tags.attributeValue, tags.string, tags.character], fontStyle: "italic" },
]);

const source: Extension = [
  html(),
  syntaxHighlighting(markup),
  // Esc is the page's in both views, words selected or not
  keymap.of(defaultKeymap.filter(({ key }) => key !== "Escape")),
  EditorView.editorAttributes.of({ class: "hne-editor hne-source" }),
];

const locked = (readOnly: boolean, reading: boolean): Extension => [
  EditorState.readOnly.of(readOnly || reading),
  EditorView.editable.of(!(readOnly || reading)),
  ticksOnly.of(reading && !readOnly),
];

/** Where a note opens: at the start of its first text. */
function firstText(state: EditorState): number {
  return state.field(modelField, false)?.runs[0]?.from ?? 0;
}

/** Whether the link being typed has its note, which changes what the file is to have. */
const taken = (state: EditorState): boolean => !!state.field(draftField, false)?.chosen?.taken;

/** Where the caret in a link being typed goes in a new text of the note, when that has the link's characters in one place, as the old one has. */
function withDraft(state: EditorState, doc: string): Caret | null {
  const r = readDraft(state);
  if (!r || r.part === "outside") return null;
  const typed = state.sliceDoc(r.draft.from, r.draft.to);
  const at = doc.indexOf(typed);
  const was = state.sliceDoc();
  if (was.indexOf(typed) !== r.draft.from || was.includes(typed, r.draft.from + 1)) return null;
  if (at < 0 || doc.includes(typed, at + 1)) return null;
  const { anchor, head } = state.selection.main;
  return { anchor: anchor - r.draft.from + at, head: head - r.draft.from + at };
}

export function createHtmlEditor(parent: HTMLElement, options: EditorOptions): HtmlEditor {
  let mode: Mode = options.mode ?? "live";
  let readOnly = options.readOnly ?? false;
  let reading = options.reading ?? false;
  const shown: { view: EditorView | null } = { view: null };
  const modes = new Compartment();
  const locks = new Compartment();

  const newState = (doc: string): EditorState => {
    const state = EditorState.create({
      doc,
      extensions: [
        // Only "\n" splits lines, so a "\r" stays in the text and every byte survives.
        EditorState.lineSeparator.of("\n"),
        history(),
        drawnSelection(),
        enterNow,
        EditorView.lineWrapping,
        noteHost.of(options.host),
        shownIn.of(shown),
        theme,
        linkState,
        heldPlaces,
        // in HTML view too, where an undo reaches the same edits
        cellGuard,
        EditorView.contentAttributes.of({ "aria-label": options.label ?? "Note" }),
        locks.of(locked(readOnly, reading)),
        modes.of(mode === "live" ? page : source),
        keymap.of(historyKeymap),
        EditorView.updateListener.of((update) => {
          if (update.docChanged || taken(update.state) !== taken(update.startState)) options.onChange?.(update.state.sliceDoc());
          if (update.selectionSet) options.onSelectionChange?.();
        }),
        options.extensions ?? [],
      ],
    });
    return state.update({ selection: EditorSelection.cursor(firstText(state)) }).state;
  };

  const view = new EditorView({ state: newState(options.doc), parent, dispatchTransactions: (trs, self) => self.update(heldUncrossed(heldPaired(heldToCell(unheld(trs))))) });
  shown.view = view;

  /** The editor a format or a block goes to, or null while the caret's cell is not typed into. */
  const formatted = (): EditorView | null => {
    const at = editorAtCaret(view);
    return at === view && view.state.field(placeField, false) ? null : at;
  };

  /** Swapping what the editor is made of takes away a cell's own editor, and the focus with it. */
  const keepingFocus = (swap: () => void): void => {
    const focused = view.dom.contains(view.dom.ownerDocument.activeElement);
    swap();
    if (focused) editorAtCaret(view).focus();
  };

  const lock = (mayNot: boolean, read: boolean): void => {
    // it ends a link being typed, so it does nothing where nothing is to change
    if (mayNot === readOnly && read === reading) return;
    [readOnly, reading] = [mayNot, read];
    leaveDraft(view);
    view.dispatch({ effects: locks.reconfigure(locked(readOnly, reading)) });
  };

  return {
    view,
    getDoc: () => view.state.sliceDoc(),
    getSettled: () => settledDoc(view.state),
    setDoc(doc) {
      // A new state, so undo cannot reach back into the previous note.
      keepingFocus(() => { view.setState(newState(doc)); });
    },
    update(doc, known) {
      const { state } = view;
      const [was, { main }] = [state.sliceDoc(), state.selection];
      if (was === doc) return;
      const caret = known ?? withDraft(state, doc);
      const changes = state.changes(caret ? differencesRound(was, doc, main.head, caret.head) : differences(was, doc));
      const goes = main.map(changes);
      // in a table cell it is said even so, or the cell is looked for again (keep-place.ts)
      const said = caret && (state.field(placeField, false) || goes.anchor !== caret.anchor || goes.head !== caret.head);
      view.dispatch({ changes, selection: said ? caret : undefined, annotations: [trusted.of(true), Transaction.addToHistory.of(false)] });
    },
    notesChanged() {
      for (const at of [view, cellEditors.get(view)]) at?.dispatch({ effects: notesChanged.of(null) });
    },
    getMode: () => mode,
    setMode(next) {
      if (next === mode) return;
      mode = next;
      leaveDraft(view);
      keepingFocus(() => {
        view.dispatch({ effects: modes.reconfigure(mode === "live" ? page : source) });
        if (mode === "source" || view.state.field(placeField, false)) return;
        // a caret left in a tag comes out where the words are
        const model = view.state.field(modelField);
        const { anchor, head } = view.state.selection.main;
        view.dispatch({ selection: EditorSelection.single(snap(model, anchor, 1), snap(model, head, 1)) });
      });
    },
    setReadOnly: (on) => { lock(on, reading); },
    setReading: (on) => { lock(readOnly, on); },
    isReading: () => reading,
    run(command) {
      // undo and redo are the note's, whatever has the caret
      const at = command === "undo" || command === "redo" ? view : formatted();
      return !!at && runCommand(at, command);
    },
    active() {
      const at = formatted();
      return at ? activeCommands(at) : new Set();
    },
    focus: () => editorAtCaret(view).focus(),
    holdPlace: () => new HeldPlace(view),
    insertTemplate(template, place) {
      if (mode !== "live") return "html";
      if (readOnly) return "reading";
      if (editorAtCaret(view).compositionStarted) return "composing";
      if ((readDraft(view.state)?.part ?? "outside") !== "outside") return "linking";
      leaveDraft(view);
      const spec = templateSpec(view.state, template, place);
      if (typeof spec === "string") return spec;
      view.dispatch(spec);
      return null;
    },
    goTo(offset) {
      const runs = view.state.field(modelField, false)?.runs ?? [];
      const run = runs.find((r) => r.to >= offset) ?? runs.at(-1);
      const at = run ? Math.min(Math.max(offset, run.from), run.to) : Math.min(offset, view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(at) });
      view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: "start" }) });
    },
    destroy: () => view.destroy(),
  };
}
