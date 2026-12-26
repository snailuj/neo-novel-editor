// The editor a page or plugin mounts.

import { defaultKeymap, history, historyKeymap, standardKeymap } from '@codemirror/commands';
import { html } from '@codemirror/lang-html';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { Compartment, EditorSelection, EditorState, Prec, Transaction, type Extension } from '@codemirror/state';
import { drawSelection, EditorView, keymap } from '@codemirror/view';
import { clipboard } from './clipboard.ts';
import { activeCommands, runCommand } from './commands.ts';
import { decorations } from './decorate.ts';
import { editFilter } from './filter.ts';
import { noteHost, type NoteHost, type NoteRef } from './host.ts';
import { liveKeys } from './keymap.ts';
import { links, linkState } from './links.ts';
import { shownIn } from './phone.ts';
import { shortcuts } from './shortcuts.ts';
import { difference, differenceRound } from './patch.ts';
import { modelField, pending, revealed, trusted } from './state.ts';
import { theme } from './theme.ts';

export type { NoteHost, NoteRef };
export type Mode = "live" | "source";
export type CommandName =
  | "bold" | "italic" | "strike" | "code" | "link" | "paragraph" | "heading1" | "heading2" | "heading3"
  | "bulletList" | "numberedList" | "taskList" | "quote" | "rule" | "undo" | "redo";

export interface EditorOptions {
  doc: string;
  host: NoteHost;
  mode?: Mode;
  readOnly?: boolean;
  /** The text box's name for assistive technology. */
  label?: string;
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
  /** Opens another note: a new history, the cursor at its first text. */
  setDoc(doc: string): void;
  /**
   * Takes in a change made to this note's file elsewhere, keeping the cursor and the undo history.
   * `caret` is where the text at the cursor stands in `doc`, when that is known: the cursor goes
   * there, and the text round it is not touched, so that a word still being composed goes on.
   */
  update(doc: string, caret?: Caret | null): void;
  getMode(): Mode;
  setMode(mode: Mode): void;
  setReadOnly(on: boolean): void;
  run(command: CommandName): boolean;
  /** Commands that apply at the cursor now, for toolbar state. */
  active(): Set<CommandName>;
  focus(): void;
  /** Puts the cursor at an offset in the file, or in the first text after it when that is a tag, and brings it to the top. */
  goTo(offset: number): void;
  destroy(): void;
}

const live: Extension = [
  modelField,
  revealed,
  pending,
  decorations,
  editFilter,
  shortcuts,
  links,
  clipboard,
  Prec.high(liveKeys),
  keymap.of(standardKeymap),
  EditorView.editorAttributes.of({ class: "hne-editor hne-live" }),
  EditorView.contentAttributes.of({ spellcheck: "true", autocorrect: "on", autocapitalize: "sentences" }),
];

/** The page's own colours, so HTML view reads as well in the dark as live mode does. */
const markup = HighlightStyle.define([
  { tag: [tags.tagName, tags.angleBracket], color: "var(--hne-accent, #0969da)" },
  { tag: [tags.attributeName, tags.comment, tags.documentMeta, tags.processingInstruction], color: "var(--hne-muted, #6e7781)" },
  { tag: [tags.attributeValue, tags.string, tags.character], fontStyle: "italic" },
]);

const source: Extension = [
  html(),
  syntaxHighlighting(markup),
  keymap.of(defaultKeymap),
  EditorView.editorAttributes.of({ class: "hne-editor hne-source" }),
];

const locked = (on: boolean): Extension => [EditorState.readOnly.of(on), EditorView.editable.of(!on)];

/** Where a note opens: at the start of its first text. */
function firstText(state: EditorState): number {
  return state.field(modelField, false)?.runs[0]?.from ?? 0;
}

export function createHtmlEditor(parent: HTMLElement, options: EditorOptions): HtmlEditor {
  let mode: Mode = options.mode ?? "live";
  let readOnly = options.readOnly ?? false;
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
        drawSelection(),
        EditorView.lineWrapping,
        noteHost.of(options.host),
        shownIn.of(shown),
        theme,
        linkState,
        EditorView.contentAttributes.of({ "aria-label": options.label ?? "Note" }),
        locks.of(locked(readOnly)),
        modes.of(mode === "live" ? live : source),
        keymap.of(historyKeymap),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) options.onChange?.(update.state.sliceDoc());
          if (update.selectionSet) options.onSelectionChange?.();
        }),
        options.extensions ?? [],
      ],
    });
    return state.update({ selection: EditorSelection.cursor(firstText(state)) }).state;
  };

  const view = new EditorView({ state: newState(options.doc), parent });
  shown.view = view;

  return {
    view,
    getDoc: () => view.state.sliceDoc(),
    setDoc(doc) {
      // A new state, so undo cannot reach back into the previous note.
      view.setState(newState(doc));
    },
    update(doc, caret) {
      const { state } = view;
      const [was, { main }] = [state.sliceDoc(), state.selection];
      if (was === doc) return;
      const changes = state.changes(caret ? differenceRound(was, doc, main.head, caret.head) : difference(was, doc)!);
      const goes = main.map(changes);
      const selection = caret && (goes.anchor !== caret.anchor || goes.head !== caret.head) ? caret : undefined;
      view.dispatch({ changes, selection, annotations: [trusted.of(true), Transaction.addToHistory.of(false)] });
    },
    getMode: () => mode,
    setMode(next) {
      if (next === mode) return;
      mode = next;
      view.dispatch({ effects: modes.reconfigure(mode === "live" ? live : source) });
    },
    setReadOnly(on) {
      readOnly = on;
      view.dispatch({ effects: locks.reconfigure(locked(on)) });
    },
    run: (command) => runCommand(view, command),
    active: () => activeCommands(view),
    focus: () => view.focus(),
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
